/*
 * Frost — layout, groups and replies.
 *
 * A new message is handled in a MutationObserver: it fires
 * right after the row is inserted into #log, before the frame is painted. So the
 * "does it fit on one line" measurement and layout choice are invisible to the viewer —
 * the message appears in its final form right away, without jumps.
 */

/* everything inside a function: names like log must not clash
   with Streamlabs scripts or the preview page */
(function init() {

    const log = document.getElementById('log');
    if (!log) {
        /* #log isn't in the document yet — wait for load */
        document.addEventListener('DOMContentLoaded', init, { once: true });
        return;
    }

    /* Streamlabs fields arrive as classes on #log (outside Streamlabs — original: nick on top) */
    const layoutMode = () =>
        log.classList.contains('layout-adaptive') ? 'adaptive' :
        log.classList.contains('layout-inline') ? 'inline' : 'stack';
    /* in the original layout (nick on top) messages aren't grouped */
    const groupingOn = () => layoutMode() !== 'stack';

    /* A nick longer than this fraction of the width always goes on top (a guess, can be tuned) */
    const MAX_INLINE_NICK = 0.5;

    /* ---------- replies ---------- */

    const replyTags = new Map();   // message id → reply tags

    function decodeIrcTag(value = '') {
        const escapes = { s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' };
        return value.replace(/\\(.)/g, (_, char) => escapes[char] ?? char);
    }

    function removeReplyMention(message, tags) {
        const parentNames = [
            tags['reply-parent-display-name'],
            tags['reply-parent-user-login']
        ].filter(Boolean).map(name => name.toLowerCase());

        const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
        let node;

        while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) {
                continue;
            }
            const match = node.textContent.match(/^\s*@([^\s]+)(?:\s+|$)/);
            if (match && parentNames.includes(match[1].toLowerCase())) {
                node.textContent = node.textContent.slice(match[0].length);
            }
            break;
        }
    }

    /* Inserts the quote if tags for the row have already arrived. Returns true if inserted. */
    function applyReply(row) {
        const tags = replyTags.get(row.dataset.id);
        const message = row.querySelector('.message');

        if (!tags || !message || message.querySelector('.reply')) {
            return false;
        }

        replyTags.delete(row.dataset.id);
        removeReplyMention(message, tags);

        const reply = document.createElement('span');
        reply.className = 'reply';

        const author = document.createElement('span');
        author.className = 'reply-author';
        author.textContent = tags['reply-parent-display-name'] || '';

        const body = document.createElement('span');
        body.className = 'reply-body';
        body.textContent = decodeIrcTag(tags['reply-parent-msg-body']);

        reply.append(author, body);
        message.prepend(reply);

        row.classList.add('is-reply');
        /* reply with the nick on top; in the inline layout — the quote, with "nick: text" below it */
        row.dataset.lay = layoutMode() === 'inline' ? 'inline' : 'stack';
        return true;
    }

    /* ---------- layout ---------- */

    function measureLayout(row) {
        if (row.classList.contains('is-reply')) {
            return layoutMode() === 'inline' ? 'inline' : 'stack';
        }
        const mode = layoutMode();
        if (mode !== 'adaptive') {
            return mode;
        }

        row.classList.add('is-inline', 'a-measure');

        const width = row.clientWidth;
        const meta = row.querySelector('.meta');
        const fits =
            row.scrollWidth <= width + 1 &&
            (!meta || meta.getBoundingClientRect().width <= width * MAX_INLINE_NICK);

        row.classList.remove('a-measure');
        return fits ? 'inline' : 'stack';
    }

        /* Inline, the quote comes first in the card, above "nick: text";
       otherwise it goes inside .message as usual */
    function placeReply(row) {
        const reply = row.querySelector('.reply');
        const message = row.querySelector('.message');
        if (!reply || !message) {
            return;
        }
        if (row.classList.contains('is-inline')) {
            if (reply.parentNode !== row) {
                row.prepend(reply);
            }
        } else if (reply.parentNode !== message) {
            message.prepend(reply);
        }
    }

    /* ---------- groups ---------- */

    const rows = () => [...log.children].filter(el =>
        el.tagName === 'DIV' &&
        !el.classList.contains('deleted') &&
        !el.classList.contains('gone')
    );

    function regroup() {
        const list = rows();
        const group = groupingOn();

        list.forEach((row, i) => {
            const prev = list[i - 1];
            const cont = group && !!prev &&
                prev.dataset.from === row.dataset.from &&
                !row.classList.contains('is-reply') &&
                !prev.classList.contains('is-reply');

            const next = list[i + 1];
            const hasNext = group && !!next &&
                next.dataset.from === row.dataset.from &&
                !row.classList.contains('is-reply') &&
                !next.classList.contains('is-reply');

            row.classList.toggle('g-cont', cont);
            row.classList.toggle('g-next', hasNext);

            /* the first message of a group (or a single one) gets its layout once */
            if (!cont && !row.dataset.lay) {
                row.dataset.lay = measureLayout(row);
            }
            /* only a single message goes inline: as soon as the viewer
           sends a second one in a row, the nick moves to the top and the messages
           go into one card, each on a new line */
        row.classList.toggle('is-inline', !cont && !hasNext && row.dataset.lay === 'inline');
        placeReply(row);
        });
    }

    /* ---------- events ---------- */

    /* internal classes the script changes itself: ignore them */
    const OWN = /\b(g-cont|g-next|is-inline|a-measure|is-reply|gone)\b/g;
    const strip = s => (s || '').replace(OWN, '').trim().replace(/\s+/g, ' ');

    new MutationObserver(records => {
        let changed = false;

        for (const r of records) {
            if (r.type === 'childList') {
                r.addedNodes.forEach(node => {
                    if (node.nodeType === 1) {
                        applyReply(node);
                    }
                });
                changed = true;
            } else if (r.target.parentNode === log &&
                       strip(r.oldValue) !== strip(r.target.className)) {
                changed = true;   // e.g. Streamlabs marked the message as deleted
            }
        }

        if (changed) {
            regroup();
        }
    }).observe(log, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
        attributeOldValue: true
    });

    /* a message hidden by the timer no longer holds the group:
       the next one becomes first and shows the nick */
    log.addEventListener('animationend', (e) => {
        if (e.animationName === 'frostOut' && e.target.parentNode === log) {
            e.target.classList.add('gone');
            regroup();
        }
    });

    document.addEventListener('onEventReceived', (event) => {
        const detail = event.detail;
        const tags =
            detail?.tags ??
            detail?.event?.tags ??
            detail?.event?.data?.tags;

        if (!tags?.['reply-parent-msg-id'] || !tags.id) {
            return;
        }

        replyTags.set(tags.id, tags);
        if (replyTags.size > 200) {
            replyTags.delete(replyTags.keys().next().value);
        }

        /* the row is already in the chat (event arrived after insertion) — finish now;
           otherwise the MutationObserver inserts the quote */
        const row = log.querySelector(`:scope > div[data-id="${CSS.escape(tags.id)}"]`);
        if (row && applyReply(row)) {
            regroup();
        }
    });

})();

/* ---------- Backup Twitch connection ----------
 *
 * Streamlabs sometimes stops delivering messages to the widget (for example,
 * when OBS starts on another scene and the chat scene is opened later, or
 * after "Refresh cache of current page"). The widget then shows nothing.
 *
 * As a safety net the widget reads the Twitch chat itself (anonymous,
 * read-only connection, no login). For every message it waits a moment for
 * Streamlabs; if Streamlabs didn't draw it, the widget draws it from the same
 * template. When Streamlabs works, this code only watches.
 *
 * Turned on by the "Twitch channel" field (data-channel on #log).
 */
(function chatRescue() {

    const log = document.getElementById('log');
    if (!log) {
        document.addEventListener('DOMContentLoaded', chatRescue, { once: true });
        return;
    }

    const channel = (log.dataset.channel || '')
        .trim().toLowerCase()
        .replace(/^.*twitch\.tv\//, '').replace(/^#/, '').replace(/[^a-z0-9_].*$/, '');
    if (!channel) {
        return;   // field is empty (or we are outside Streamlabs)
    }

    const TAG = '[chat-rescue]';
    const WAIT_MS = 1500;        // how long Streamlabs gets to draw a message itself
    const MAX_OWN_ROWS = 60;
    const template = document.getElementById('chatlist_item');

    /* Streamlabs counts as alive while it draws the messages we see on Twitch.
       After a few misses in a row we stop waiting and draw right away. */
    let misses = 0;
    const TAKEOVER_AFTER = 2;

    const pending = new Map();   // message id → timer

    function rowById(id) {
        return log.querySelector(`:scope > div[data-id="${CSS.escape(id)}"]`);
    }

    /* Streamlabs drew the message: forget our timer; if we already drew it, drop the duplicate */
    new MutationObserver(records => {
        for (const r of records) {
            r.addedNodes.forEach(node => {
                if (node.nodeType !== 1 || node.parentNode !== log || node.dataset.rescue) {
                    return;
                }
                misses = 0;
                const id = node.dataset.id;
                if (!id) {
                    return;
                }
                if (pending.has(id)) {
                    clearTimeout(pending.get(id));
                    pending.delete(id);
                }
                const own = log.querySelector(`:scope > div[data-rescue][data-id="${CSS.escape(id)}"]`);
                if (own) {
                    node.remove();
                }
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

        row.dataset.rescue = '1';
        row.dataset.login = login;
        if (action) {
            row.classList.add('action');
        }

        const badges = row.querySelector('.badges');
        if (badges) {
            (msg.tags.badges || '').split(',').forEach(b => {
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
        }

        log.append(row);

        const own = log.querySelectorAll(':scope > div[data-rescue]');
        for (let i = 0; i < own.length - MAX_OWN_ROWS; i++) {
            own[i].remove();
        }

        /* the style's scripts (replies, groups) listen to this event, as with Streamlabs */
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

    function onPrivmsg(msg) {
        const id = msg.tags.id;
        if (!id || rowById(id)) {
            return;
        }

        if (misses >= TAKEOVER_AFTER) {
            draw(msg);
            return;
        }

        pending.set(id, setTimeout(() => {
            pending.delete(id);
            if (!rowById(id)) {
                misses++;
                if (misses === TAKEOVER_AFTER) {
                    console.warn(TAG, 'Streamlabs is silent, drawing messages from the backup connection');
                }
                draw(msg);
            }
        }, WAIT_MS));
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
        const rows = [...log.querySelectorAll(':scope > div[data-rescue]')]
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

        try {
            socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
        } catch (err) {
            console.warn(TAG, 'cannot open the socket', err);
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
                    case 'JOIN':
                        retry = 0;
                        console.info(TAG, 'connected to #' + channel);
                        break;
                    case 'RECONNECT':
                        ws.close();
                        break;
                    case 'PRIVMSG':
                        onPrivmsg(msg);
                        break;
                    case 'CLEARMSG':
                    case 'CLEARCHAT':
                        onClear(msg);
                        break;
                }
            });
        };

        ws.onclose = () => {
            if (socket === ws) {
                socket = null;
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
