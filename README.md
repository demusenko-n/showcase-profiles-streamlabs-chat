# Streamlabs chat styles

**Live preview:** https://demusenko-n.github.io/showcase-profiles-streamlabs-chat/

Custom styles for the Streamlabs Chat Box widget. Each top-level folder is one style
(`chat.html`, `chat.css`, `chat.js`, `fields.json`). To use a style, paste these files into the
HTML, CSS, JS and Fields tabs of the widget's custom code editor.

The preview page loads every style straight from this repository, lets you tweak its fields,
upload your own background and drag the chat frame to get the coordinates for OBS.

## Without Streamlabs

Any style can also run without Streamlabs: `overlay.html` reads the Twitch chat directly
(anonymous read-only connection) and draws it with the style's own template. Badge pictures
come from [api.ivr.fi](https://api.ivr.fi). On the preview page, enter the Twitch channel,
tick "живой чат канала в превью" to see the live chat, then press "Скопировать ссылку для OBS"
and use that link as an OBS Browser source. Settings (style fields, font size, hide delay,
hidden nicks, `!commands`) are part of the link; paste a link back into the preview page to edit it.

Made with the help of [Claude](https://claude.ai) by Anthropic.

Licensed under the [MIT License](LICENSE).
