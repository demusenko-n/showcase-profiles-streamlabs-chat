/*
 * Twitch direct — test widget.
 *
 * Reads the Twitch chat itself over Twitch's official IRC WebSocket gateway
 * (anonymous read-only "justinfan" login, no token) and draws the messages.
 * Streamlabs only hosts the page: its own messages are hidden, so the chat
 * does not depend on Streamlabs delivering events.
 *
 * Status line (top left): yellow = connecting, green = connected, red = lost.
 * Console lines start with [twitch-direct].
 */
(function twitchDirect() {

    const box = document.getElementById('twitch');
    const statusEl = document.getElementById('status');
    if (!box) {
        document.addEventListener('DOMContentLoaded', twitchDirect, { once: true });
        return;
    }

    const TAG = '[twitch-direct]';
    const MAX_ROWS = 50;

    if (box.dataset.status === 'hide') {
        statusEl.classList.add('hidden');
    }

    function status(state, text) {
        statusEl.className = state + (box.dataset.status === 'hide' ? ' hidden' : '');
        statusEl.innerHTML = '<span class="dot"></span>';
        statusEl.append(text);
        console.info(TAG, text);
    }

    const channel = (box.dataset.channel || '')
        .trim().toLowerCase()
        .replace(/^.*twitch\.tv\//, '').replace(/^#/, '').replace(/[^a-z0-9_].*$/, '');

    if (!channel) {
        status('bad', 'Канал Twitch не указан');
        return;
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

    /* ---------- drawing ---------- */

    const EMOTE = id => `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/1.0`;

    /* text with Twitch emotes: positions are in code points */
    function fillMessage(el, text, emotesTag) {
        const chars = Array.from(text);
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

        let pos = 0;
        for (const { id, a, b } of spots) {
            if (a < pos) {
                continue;
            }
            el.append(chars.slice(pos, a).join(''));
            const span = document.createElement('span');
            span.className = 'emote';
            const img = document.createElement('img');
            img.src = EMOTE(id);
            img.alt = chars.slice(a, b + 1).join('');
            span.append(img);
            el.append(span);
            pos = b + 1;
        }
        el.append(chars.slice(pos).join(''));
    }

    /* global badge images (public CDN); unknown badges are skipped */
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

    function removeReplyMention(text, tags) {
        const names = [tags['reply-parent-display-name'], tags['reply-parent-user-login']]
            .filter(Boolean).map(n => n.toLowerCase());
        const match = text.match(/^\s*@([^\s]+)(?:\s+|$)/);
        return match && names.includes(match[1].toLowerCase()) ? text.slice(match[0].length) : text;
    }

    function draw(msg) {
        const tags = msg.tags;
        const login = msg.prefix.split('!')[0];
        const name = tags['display-name'] || login;
        let text = msg.params[1] || '';
        let action = false;

        const me = text.match(/^\u0001ACTION (.*)\u0001$/);
        if (me) {
            text = me[1];
            action = true;
        }

        const row = document.createElement('div');
        row.dataset.id = tags.id || '';
        row.dataset.login = login;
        row.dataset.from = name;
        if (action) {
            row.classList.add('action');
        }

        if (tags['reply-parent-msg-id']) {
            text = removeReplyMention(text, tags);
            const reply = document.createElement('span');
            reply.className = 'reply';
            reply.textContent = (tags['reply-parent-display-name'] || '') + ': ' +
                (tags['reply-parent-msg-body'] || '');
            row.append(reply);
        }

        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.style.color = tags.color || colorFor(login);

        const badges = document.createElement('span');
        badges.className = 'badges';
        (tags.badges || '').split(',').forEach(b => {
            const id = BADGE[b.split('/')[0]];
            if (!id) {
                return;
            }
            const img = document.createElement('img');
            img.className = 'badge';
            img.src = `https://static-cdn.jtvnw.net/badges/v1/${id}/1`;
            img.onerror = () => img.remove();
            badges.append(img);
        });

        const nameEl = document.createElement('span');
        nameEl.className = 'name';
        nameEl.textContent = name;
        meta.append(badges, nameEl);

        const message = document.createElement('span');
        message.className = 'message';
        if (action) {
            message.style.color = meta.style.color;
        }
        fillMessage(message, text, tags.emotes);

        row.append(meta, ' ', message);
        box.append(row);

        while (box.children.length > MAX_ROWS) {
            box.firstElementChild.remove();
        }
    }

    function clear(msg) {
        if (msg.command === 'CLEARMSG') {
            const id = msg.tags['target-msg-id'];
            const row = id && box.querySelector(`:scope > div[data-id="${CSS.escape(id)}"]`);
            if (row) {
                row.classList.add('deleted');
            }
            return;
        }
        /* CLEARCHAT: one viewer (timeout/ban) or the whole chat */
        const user = (msg.params[1] || '').toLowerCase();
        [...box.children]
            .filter(row => !user || row.dataset.login === user)
            .forEach(row => row.classList.add('deleted'));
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

        let ws;
        try {
            ws = socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
        } catch (err) {
            console.warn(TAG, err);
            status('bad', 'Не удалось открыть соединение: ' + err.message);
            scheduleReconnect();
            return;
        }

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
                        if (retry || !statusEl.classList.contains('ok')) {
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
                        draw(msg);
                        break;
                    case 'CLEARMSG':
                    case 'CLEARCHAT':
                        clear(msg);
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
