function decodeIrcTag(value = '') {
    const escapes = {
        s: ' ',
        ':': ';',
        '\\': '\\',
        r: '\r',
        n: '\n'
    };

    return value.replace(
        /\\(.)/g,
        (_, char) => escapes[char] ?? char
    );
}

function removeReplyMention(message, tags) {
    const parentNames = [
        tags['reply-parent-display-name'],
        tags['reply-parent-user-login']
    ].filter(Boolean).map(name => name.toLowerCase());

    const walker = document.createTreeWalker(
        message,
        NodeFilter.SHOW_TEXT
    );

    let node;

    while ((node = walker.nextNode())) {
        if (!node.textContent.trim()) {
            continue;
        }

        const match = node.textContent.match(
            /^\s*@([^\s]+)(?:\s+|$)/
        );

        if (match && parentNames.includes(match[1].toLowerCase())) {
            node.textContent = node.textContent.slice(match[0].length);
        }

        break;
    }
}

document.addEventListener('onEventReceived', (event) => {
    const detail = event.detail;

    const tags =
        detail?.tags ??
        detail?.event?.tags ??
        detail?.event?.data?.tags;

    if (!tags?.['reply-parent-msg-id'] || !tags.id) {
        return;
    }

    const parentName = tags['reply-parent-display-name'];
    const parentBody = decodeIrcTag(tags['reply-parent-msg-body']);
    const messageId = tags.id;

    function insertReply(attempt = 0) {
        const row = document.querySelector(
            `#log > div[data-id="${CSS.escape(messageId)}"]`
        );

        const message = row?.querySelector('.message');

        if (!message) {
            if (attempt < 20) {
                setTimeout(() => insertReply(attempt + 1), 50);
            }
            return;
        }

        if (message.querySelector('.reply')) {
            return;
        }

        removeReplyMention(message, tags);

        const reply = document.createElement('span');
        reply.className = 'reply';

        const author = document.createElement('span');
        author.className = 'reply-author';
        author.textContent = parentName || '';

        const body = document.createElement('span');
        body.className = 'reply-body';
        body.textContent = parentBody;

        reply.append(author, body);
        message.prepend(reply);
    }

    insertReply();
});
/* ---------- Twitch direct + badges from Streamlabs ----------
 *
 * Messages are read straight from Twitch over its official IRC WebSocket
 * gateway (anonymous read-only "justinfan" login, no token) and drawn into
 * #log with the same template, so the style works as before. The chat
 * doesn't depend on Streamlabs delivering events.
 *
 * Streamlabs keeps working in the background, unseen: its rows are used only
 * to learn badge pictures (IRC gives just "moderator/1", "subscriber/3012"),
 * then removed. Learned pictures are kept in localStorage, so they survive
 * a restart and stay when Streamlabs goes silent. Until a badge is learned,
 * a built-in picture for common global badges is used.
 *
 * Status line (top left): yellow = connecting, green = connected, red = lost;
 * after the dot: whether Streamlabs is delivering messages too.
 * Console lines start with [twitch-hybrid].
 */
(function twitchHybrid() {

    const log = document.getElementById('log');
    if (!log) {
        document.addEventListener('DOMContentLoaded', twitchHybrid, { once: true });
        return;
    }

    const channel = (log.dataset.channel || '')
        .trim().toLowerCase()
        .replace(/^.*twitch\.tv\//, '').replace(/^#/, '').replace(/[^a-z0-9_].*$/, '');

    const TAG = '[twitch-hybrid]';
    const MAX_ROWS = 60;
    const template = document.getElementById('chatlist_item');
    const statusEl = document.getElementById('status');
    const hideStatus = log.dataset.status === 'hide';

    let twitchState = '';
    let twitchText = '';
    let slText = '';

    function renderStatus() {
        if (statusEl) {
            statusEl.className = twitchState + (hideStatus ? ' hidden' : '');
            statusEl.innerHTML = '<span class="dot"></span>';
            statusEl.append(twitchText + (slText ? ' · ' + slText : ''));
        }
    }

    function status(state, text) {
        twitchState = state;
        twitchText = text;
        renderStatus();
        console.info(TAG, text);
    }

    function slStatus(text) {
        if (text !== slText) {
            slText = text;
            renderStatus();
            console.info(TAG, text);
        }
    }

    if (!channel) {
        status('bad', 'Канал Twitch не указан');
        return;
    }

    function rowById(id) {
        return log.querySelector(`:scope > div[data-twitch][data-id="${CSS.escape(id)}"]`);
    }

    /* ---------- badges learned from Streamlabs ----------
       IRC message (id → "moderator/1,subscriber/3012") and the Streamlabs row
       with the same id (pictures in the same order) make a pair: from it we
       learn which picture belongs to which badge. */

    const STORE = 'twitchBadges:' + channel;
    let learned = {};
    try {
        learned = JSON.parse(localStorage.getItem(STORE)) || {};
    } catch (err) {
        learned = {};
    }

    const ircBadges = new Map();   // message id → ['moderator/1', ...]
    const slBadges = new Map();    // message id → [picture url, ...]

    function remember(map, id, value) {
        map.set(id, value);
        if (map.size > 200) {
            map.delete(map.keys().next().value);
        }
    }

    function learn(id) {
        const keys = ircBadges.get(id);
        const pics = slBadges.get(id);
        if (!keys || !pics) {
            return;
        }
        ircBadges.delete(id);
        slBadges.delete(id);
        if (keys.length !== pics.length) {
            return;   // can't tell which picture is which
        }

        let changed = false;
        keys.forEach((key, i) => {
            if (learned[key] !== pics[i]) {
                learned[key] = pics[i];
                changed = true;
            }
        });
        if (changed) {
            try {
                localStorage.setItem(STORE, JSON.stringify(learned));
            } catch (err) { /* no storage: keep in memory only */ }
            console.info(TAG, 'badges learned:', keys.join(', '));
            /* rows already on screen get the new pictures too */
            log.querySelectorAll(':scope > div[data-twitch]').forEach(fillBadges);
        }
    }

    /* ---------- is Streamlabs delivering? ---------- */

    const SL_WAIT_MS = 5000;
    const SL_SILENT_AFTER = 3;    // misses in a row
    const slSeen = new Set();
    let slMisses = 0;

    function watchStreamlabs(id) {
        setTimeout(() => {
            if (slSeen.has(id)) {
                return;
            }
            slMisses++;
            if (slMisses >= SL_SILENT_AFTER) {
                slStatus('Streamlabs молчит');
            }
        }, SL_WAIT_MS);
    }

    /* rows drawn by Streamlabs itself: read their badges, then remove them */
    new MutationObserver(records => {
        for (const r of records) {
            r.addedNodes.forEach(node => {
                if (node.nodeType !== 1 || node.parentNode !== log || node.dataset.twitch) {
                    return;
                }
                const id = node.dataset.id;
                if (id) {
                    const pics = [...new Set(
                        [...node.querySelectorAll('.badges img, img.badge')].map(img => img.src)
                    )];
                    remember(slBadges, id, pics);
                    slSeen.add(id);
                    if (slSeen.size > 300) {
                        slSeen.delete(slSeen.values().next().value);
                    }
                    slMisses = 0;
                    slStatus('Streamlabs ✓');
                    learn(id);
                }
                node.remove();
            });
        }
    }).observe(log, { childList: true });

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

    /* learned picture first, then the built-in one; unknown badges are skipped */
    function badgeUrl(key) {
        if (learned[key]) {
            return learned[key];
        }
        const id = BADGE[key.split('/')[0]];
        return id ? `https://static-cdn.jtvnw.net/badges/v1/${id}/1` : '';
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
        fillBadges(row);

        log.append(row);

        const own = log.querySelectorAll(':scope > div[data-twitch]');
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
    }

    function markDeleted(rows) {
        rows.forEach(row => row.classList.add('deleted'));
    }

    function onClear(msg) {
        if (msg.command === 'CLEARMSG') {
            const row = msg.tags['target-msg-id'] && rowById(msg.tags['target-msg-id']);
            if (row) {
                markDeleted([row]);
            }
            return;
        }
        /* CLEARCHAT: one viewer (timeout/ban) or the whole chat */
        const user = (msg.params[1] || '').toLowerCase();
        const rows = [...log.querySelectorAll(':scope > div[data-twitch]')]
            .filter(row => !user || row.dataset.login === user);
        markDeleted(rows);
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
                        if (retry || !statusEl || !statusEl.classList.contains('ok')) {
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
                        if (msg.tags.id && !rowById(msg.tags.id)) {
                            remember(ircBadges, msg.tags.id,
                                (msg.tags.badges || '').split(',').filter(Boolean));
                            draw(msg);
                            learn(msg.tags.id);
                            watchStreamlabs(msg.tags.id);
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

    connect();

})();
