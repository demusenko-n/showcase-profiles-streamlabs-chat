/*
 * overlay.js — the chat engine for overlay.html (no Streamlabs).
 *
 * Messages are read straight from Twitch over its official IRC WebSocket
 * gateway (anonymous read-only "justinfan" login, no token) and drawn into
 * #log with the style's own #chatlist_item template, the same way Streamlabs
 * does it, so every style works unchanged. The style's scripts get the usual
 * onEventReceived event.
 *
 * Badge pictures: IRC gives only names ("moderator/1", "subscriber/3012").
 * Pictures come from api.ivr.fi (a public mirror of Twitch's badge API, no
 * key needed): the global list (all of Twitch's badges, including new event
 * ones) and the channel's own (subs, bits). Both are kept in localStorage and
 * refreshed every 12 hours; if the service is down, the saved copy is used,
 * then a few built-in pictures.
 *
 * Console lines start with [twitch-chat].
 */
window.startTwitchChat = function startTwitchChat(cfg) {

    const log = cfg.log;
    const channel = cfg.channel;
    const ignore = new Set(cfg.ignore || []);
    const hideCommands = !!cfg.hideCommands;
    const statusEl = cfg.statusEl;

    const TAG = '[twitch-chat]';
    const BADGES_API = 'https://api.ivr.fi/v2/twitch/badges/';
    const BADGES_TTL = 12 * 60 * 60 * 1000;
    const MAX_ROWS = 60;
    const template = cfg.template;

    /* Status (top left): yellow = connecting, green = connected, red = problem.
       Mode "auto" shows it only while something is wrong (and briefly after connecting),
       "always" keeps it, "never" hides it. */
    const statusMode = cfg.statusMode || 'auto';
    let statusTimer = 0;
    let connected = false;

    function status(state, text) {
        console.info(TAG, text);
        if (!statusEl) {
            return;
        }
        statusEl.className = state;
        statusEl.innerHTML = '<span class="dot"></span>';
        statusEl.append(text);
        clearTimeout(statusTimer);
        statusEl.hidden = statusMode === 'never';
        if (statusMode === 'auto' && state === 'ok') {
            statusTimer = setTimeout(() => { statusEl.hidden = true; }, 4000);
        }
    }

    if (!channel) {
        status('bad', 'Канал Twitch не указан');
        return;
    }

    function rowById(id) {
        return log.querySelector(`:scope > div[data-id="${CSS.escape(id)}"]`);
    }

    /* ---------- IRC parsing ---------- */

    function decodeTag(value = '') {
        const escapes = { s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' };
        return value.replace(/\\(.)/g, (_, c) => escapes[c] ?? c);
    }

    function parse(line) {
        const msg = { tags: {}, prefix: '', command: '', params: [] };
        let rest = line;

        if (rest[0] === '@') {
            const end = rest.indexOf(' ');
            rest.slice(1, end).split(';').forEach(pair => {
                const eq = pair.indexOf('=');
                const key = eq < 0 ? pair : pair.slice(0, eq);
                msg.tags[key] = eq < 0 ? '' : decodeTag(pair.slice(eq + 1));
            });
            rest = rest.slice(end + 1);
        }
        if (rest[0] === ':') {
            const end = rest.indexOf(' ');
            msg.prefix = rest.slice(1, end);
            rest = rest.slice(end + 1);
        }
        const trail = rest.indexOf(' :');
        const head = trail < 0 ? rest : rest.slice(0, trail);
        msg.params = head.split(' ').filter(Boolean);
        msg.command = msg.params.shift() || '';
        if (trail >= 0) {
            msg.params.push(rest.slice(trail + 2));
        }
        return msg;
    }

    /* ---------- drawing a message ---------- */

    const esc = s => s.replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);

    const EMOTE = id => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/1.0`;

    function messageHtml(text, emotesTag) {
        const chars = Array.from(text);   // Twitch counts positions in code points
        const spots = [];

        (emotesTag || '').split('/').filter(Boolean).forEach(part => {
            const [id, ranges] = part.split(':');
            (ranges || '').split(',').forEach(range => {
                const [a, b] = range.split('-').map(Number);
                if (!isNaN(a) && !isNaN(b)) {
                    spots.push({ id, a, b });
                }
            });
        });
        spots.sort((x, y) => x.a - y.a);

        let html = '';
        let pos = 0;
        for (const { id, a, b } of spots) {
            if (a < pos) {
                continue;
            }
            html += esc(chars.slice(pos, a).join(''));
            const url = EMOTE(encodeURIComponent(id));
            html += `<span class="emote" style="background-image: url(${url})"><img src="${url}"></span>`;
            pos = b + 1;
        }
        return html + esc(chars.slice(pos).join(''));
    }

    const BADGE = {
        broadcaster: '5527c58c-fb7d-422d-b71b-f309dcb85cc1',
        moderator: '3267646d-33f0-4b17-b3df-f923a41db1d0',
        vip: 'b817aba4-fad8-49e2-b88a-7cc744dfa6ec',
        subscriber: '5d9f2208-5dd8-11e7-8513-2ff4adfae661',
        partner: 'd12a2e27-16f6-41d0-ab77-b780518f00a3',
        premium: 'bbbe0db0-a598-423e-86d0-f9fb98ca1933',
        turbo: 'bd444ec6-8f34-4bf9-91f4-af1e3428d80f'
    };

    const DEFAULT_COLORS = [
        '#FF0000', '#0000FF', '#008000', '#B22222', '#FF7F50', '#9ACD32', '#FF4500',
        '#2E8B57', '#DAA520', '#D2691E', '#5F9EA0', '#1E90FF', '#FF69B4', '#8A2BE2', '#00FF7F'
    ];

    function colorFor(login) {
        let h = 0;
        for (const c of login) {
            h = (h * 31 + c.charCodeAt(0)) | 0;
        }
        return DEFAULT_COLORS[Math.abs(h) % DEFAULT_COLORS.length];
    }

    /* ---------- badge pictures ---------- */

    const badgeMaps = { channel: {}, global: {} };   // "set/version" → picture url

    function storageKey(kind) {
        return 'twitchBadges:' + (kind === 'channel' ? channel : 'global');
    }

    function readSaved(kind) {
        try {
            return JSON.parse(localStorage.getItem(storageKey(kind))) || null;
        } catch (err) {
            return null;
        }
    }

    /* the API answer → compact map */
    function toMap(list) {
        const map = {};
        (Array.isArray(list) ? list : []).forEach(set => {
            (set.versions || []).forEach(v => {
                const url = v.image_url_2x || v.image_url_1x;
                if (set.set_id && v.id && url) {
                    map[set.set_id + '/' + v.id] = url;
                }
            });
        });
        return map;
    }

    async function loadBadges(kind) {
        const saved = readSaved(kind);
        if (saved && saved.map) {
            badgeMaps[kind] = saved.map;
        }
        if (saved && Date.now() - saved.time < BADGES_TTL) {
            return true;
        }

        const url = BADGES_API + (kind === 'channel' ? 'channel?login=' + encodeURIComponent(channel) : 'global');
        try {
            const res = await fetch(url);
            if (!res.ok) {
                throw new Error('HTTP ' + res.status);
            }
            const map = toMap(await res.json());
            if (!Object.keys(map).length) {
                throw new Error('empty list');
            }
            badgeMaps[kind] = map;
            try {
                localStorage.setItem(storageKey(kind), JSON.stringify({ time: Date.now(), map }));
            } catch (err) { /* no storage: keep in memory only */ }
            console.info(TAG, kind + ' badges loaded:', Object.keys(map).length);
            return true;
        } catch (err) {
            console.warn(TAG, kind + ' badges not loaded (' + err.message + ')' +
                (saved ? ', using the saved copy' : ''));
            return false;
        }
    }

    function refreshAllBadges() {
        log.querySelectorAll(':scope > div').forEach(fillBadges);
    }

    async function updateBadges() {
        const ok = await Promise.all([loadBadges('global'), loadBadges('channel')]);
        refreshAllBadges();
        /* the service didn't answer: try again in 10 minutes, otherwise when the lists get old */
        setTimeout(updateBadges, ok.every(Boolean) ? BADGES_TTL : 10 * 60 * 1000);
    }

    /* channel badges first (subs, bits), then global, then built-in */
    function badgeUrl(key) {
        const url = badgeMaps.channel[key] || badgeMaps.global[key];
        if (url) {
            return url;
        }
        const id = BADGE[key.split('/')[0]];
        return id ? `https://static-cdn.jtvnw.net/badges/v1/${id}/2` : '';
    }

    function fillBadges(row) {
        const box = row.querySelector('.badges');
        if (!box) {
            return;
        }
        const urls = (row.dataset.badges || '').split(',').filter(Boolean).map(badgeUrl).filter(Boolean);
        const now = [...box.querySelectorAll('img')].map(img => img.src);
        if (now.join() === urls.join()) {
            return;
        }
        box.textContent = '';
        urls.forEach(url => {
            const img = document.createElement('img');
            img.className = 'badge';
            img.src = url;
            img.onerror = () => img.remove();
            box.append(img);
        });
    }

    function draw(msg) {
        if (!template || rowById(msg.tags.id)) {
            return;
        }

        const login = msg.prefix.split('!')[0];
        const name = msg.tags['display-name'] || login;
        let text = msg.params[1] || '';
        let action = false;

        const me = text.match(/^\u0001ACTION (.*)\u0001$/);
        if (me) {
            text = me[1];
            action = true;
        }

        const values = {
            from: esc(name),
            messageId: esc(msg.tags.id),
            color: esc(msg.tags.color || colorFor(login)),
            message: messageHtml(text, msg.tags.emotes)
        };

        const wrap = document.createElement('div');
        wrap.innerHTML = template.innerHTML.replace(/\{(\w+)\}/g, (m, k) => k in values ? values[k] : m);
        const row = wrap.querySelector('div');
        if (!row) {
            return;
        }

        row.dataset.twitch = '1';
        row.dataset.login = login;
        if (action) {
            row.classList.add('action');
        }

        row.dataset.badges = msg.tags.badges || '';

        const parentId = msg.tags['reply-parent-msg-id'];
        if (parentId) {
            row.dataset.replyTo = parentId;
            if (deletedIds.has(parentId)) {
                msg.tags['reply-parent-msg-body'] = DELETED_TEXT;
            }
        }
        fillBadges(row);

        log.append(row);

        const own = log.querySelectorAll(':scope > div');
        for (let i = 0; i < own.length - MAX_ROWS; i++) {
            own[i].remove();
        }

        /* the style's reply script listens to this event, as with Streamlabs */
        document.dispatchEvent(new CustomEvent('onEventReceived', {
            detail: {
                command: 'PRIVMSG',
                from: name,
                messageId: msg.tags.id,
                body: text,
                tags: msg.tags
            }
        }));

        if (parentId && deletedIds.has(parentId)) {
            hideQuotes();
            setTimeout(hideQuotes, 1500);
        }
    }

    /* own filters instead of Streamlabs': hidden nicks and !commands */
    function filtered(msg) {
        const login = msg.prefix.split('!')[0].toLowerCase();
        if (ignore.has(login)) {
            return true;
        }
        return hideCommands && /^\s*!/.test(msg.params[1] || '');
    }

    /* ---------- deletions ----------
       A deleted message disappears, and replies to it lose its text in the quote:
       "сообщение удалено" instead (also for replies that arrive later). */

    const DELETED_TEXT = 'сообщение удалено';
    const seen = new Map();        // message id → author login (recent messages, also filtered ones)
    const deletedIds = new Set();

    function capped(collection, max) {
        while (collection.size > max) {
            const first = collection.keys().next().value;
            collection.delete(first);
        }
    }

    function remember(msg) {
        seen.set(msg.tags.id, msg.prefix.split('!')[0].toLowerCase());
        capped(seen, 1000);
    }

    /* quotes are inserted by the style's script, sometimes a moment later — so check twice */
    function hideQuotes() {
        log.querySelectorAll(':scope > div[data-reply-to]').forEach(row => {
            if (!deletedIds.has(row.dataset.replyTo)) {
                return;
            }
            const body = row.querySelector('.reply-body');
            if (body && !body.dataset.gone) {
                body.dataset.gone = '1';
                body.textContent = DELETED_TEXT;
                body.style.fontStyle = 'italic';
            }
        });
    }

    function deleteMessages(ids) {
        ids.forEach(id => deletedIds.add(id));
        capped(deletedIds, 1000);
        ids.forEach(id => {
            const row = rowById(id);
            if (row) {
                row.classList.add('deleted');
            }
        });
        hideQuotes();
        setTimeout(hideQuotes, 1500);
    }

    function onClear(msg) {
        if (msg.command === 'CLEARMSG') {
            if (msg.tags['target-msg-id']) {
                deleteMessages([msg.tags['target-msg-id']]);
            }
            return;
        }
        /* CLEARCHAT: one viewer (timeout/ban) or the whole chat */
        const user = (msg.params[1] || '').toLowerCase();
        const ids = [...seen].filter(([, login]) => !user || login === user).map(([id]) => id);
        deleteMessages(ids);
        log.querySelectorAll(':scope > div').forEach(row => {
            if (!user || row.dataset.login === user) {
                row.classList.add('deleted');
            }
        });
    }

    /* ---------- connection ---------- */

    let socket = null;
    let lastData = 0;
    let retry = 0;
    let retryTimer = 0;

    function connect() {
        clearTimeout(retryTimer);
        if (socket && socket.readyState <= 1) {
            return;
        }

        status('', 'Подключение к #' + channel + '…');

        try {
            socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
        } catch (err) {
            status('bad', 'Не удалось открыть соединение: ' + err.message);
            scheduleReconnect();
            return;
        }

        const ws = socket;
        ws.onopen = () => {
            lastData = Date.now();
            ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
            ws.send('PASS SCHMOOPIIE');
            ws.send('NICK justinfan' + Math.floor(10000 + Math.random() * 80000));
            ws.send('JOIN #' + channel);
        };

        ws.onmessage = (event) => {
            lastData = Date.now();
            String(event.data).split('\r\n').forEach(line => {
                if (!line) {
                    return;
                }
                const msg = parse(line);
                switch (msg.command) {
                    case 'PING':
                        ws.send('PONG :' + (msg.params[0] || 'tmi.twitch.tv'));
                        break;
                    case 'ROOMSTATE':
                    case 'JOIN':
                        if (!connected) {
                            connected = true;
                            retry = 0;
                            status('ok', 'Twitch: #' + channel);
                        }
                        break;
                    case 'NOTICE':
                        console.warn(TAG, 'notice:', msg.params[1]);
                        break;
                    case 'RECONNECT':
                        ws.close();
                        break;
                    case 'PRIVMSG':
                        if (msg.tags.id) {
                            remember(msg);
                        }
                        if (msg.tags.id && !rowById(msg.tags.id) && !filtered(msg)) {
                            draw(msg);
                        }
                        break;
                    case 'CLEARMSG':
                    case 'CLEARCHAT':
                        onClear(msg);
                        break;
                }
            });
        };

        ws.onerror = () => console.warn(TAG, 'socket error');

        ws.onclose = (event) => {
            if (socket === ws) {
                socket = null;
                connected = false;
                status('bad', 'Соединение потеряно (код ' + event.code + '), переподключение…');
                scheduleReconnect();
            }
        };
    }

    function scheduleReconnect() {
        clearTimeout(retryTimer);
        const delay = Math.min(30000, 1000 * 2 ** retry++);
        retryTimer = setTimeout(connect, delay);
    }

    /* Twitch sends PING about every 5 minutes: a long silence means the connection is dead */
    setInterval(() => {
        if (socket && socket.readyState === 1 && Date.now() - lastData > 7 * 60000) {
            console.warn(TAG, 'no data for too long, reconnecting');
            socket.close();
        }
    }, 30000);

    /* OBS: when the source is shown again, make sure we are connected right away */
    function wake() {
        if (!socket || socket.readyState > 1) {
            retry = 0;
            connect();
        }
    }
    window.addEventListener('obsSourceVisibleChanged', e => e.detail?.visible && wake());
    window.addEventListener('obsSourceActiveChanged', e => e.detail?.active && wake());
    document.addEventListener('visibilitychange', () => !document.hidden && wake());
    window.addEventListener('online', wake);

    updateBadges();
    connect();
};
