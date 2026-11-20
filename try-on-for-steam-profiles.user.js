// ==UserScript==
// @name         Try-On for Steam Profiles
// @namespace    https://github.com/brunosuzano/try-on-for-steam-profiles
// @version      1.59
// @description  Preview Steam profile backgrounds, avatars, avatar frames, mini profiles and themes before you buy or equip them
// @author       Bruno Moreira
// @license      MIT
// @homepageURL  https://github.com/brunosuzano/try-on-for-steam-profiles
// @supportURL   https://github.com/brunosuzano/try-on-for-steam-profiles/issues
// @downloadURL  https://raw.githubusercontent.com/brunosuzano/try-on-for-steam-profiles/main/try-on-for-steam-profiles.user.js
// @updateURL    https://raw.githubusercontent.com/brunosuzano/try-on-for-steam-profiles/main/try-on-for-steam-profiles.user.js
// @icon         data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAALxSURBVFhH7ZdNTxNBGMfLl4C49WBQmK1gjbzNatuIvGpBAnZpbNEgxTa0kIoItJjgQSWgRtuYqCVGYyIXLwY9EY3U+BK5mGjCwZiY+AUkHJoQDuQxz9DZtLttpaW8HJzkl9l5nnnm/+/sbrqj0yW0IkNVuZ7QiCBKX/WiBPmErUloBDUSNXkrEMSaAT2RVtSFeYdIK0Ip9SWpC6U0qJm4xewhdJCJFxJq1It0lSfEui6osgdB6p6AY66pvIBr4Zq4NtcRRBorPFC5X6cnNMyDZSfd8YKbcMQ2nBVYoxZOBWooO0FoWKcX6QIbHDSxCRXyCOwtM2u27F9gTaU8miRm7gtB/chT1ifGUWu9ji7gDizjYF9FM0uSWgcYG5zQd/8d+B5ENwTONTZ0Aal1KiLy9BdwR2PgeR9jvW16QcmhVnwHlnX8FxTXtLJkicUOtN2nEUHO33jBUMcRrMFaXKNh7DkTVtN4dYblUYvrbshAz9QsGEztShFeYyydgbZ7bzXiCMZzMmDqvKS55xhLZ8A68UojjmA8JwPGeofGAMbSGbB4w9D75k+SOI4xnpMBk5xiB+T0O4DUDkbgzMNP4JhZZD2OeS5rA92TLzXPAMYyGchE1gY4G30LkGHvEESv2OHHaCvrcbwpA67br6Fz7AkDr9X5RAN29zj8CrTA76BVAccYz9qAJzwHhxvPKQUcjLlDcykNXO8fSBLnYDxrA+XHZY04x2Du2FoDbf6wRlQNzlEb2NQtKGtyQQltBTnwGCpO9WgE1eAcnIs1WMsftJwfwuqua1BMT4NAJBAIxU+pzOAcIrEarOUimchoYDvYnQYsdX4I+RZTYnV9AGvvNwX1nwznc6gflh85FdRvAaejqeW/gV1lYP2jdGcMrH+URnbMAKERXZF49BAeTLbfAF1Vzol4NNtuA8rRLN4Kqs0XJ+94v2vE823gZ6AFGk8030LNRAOsddju+gcuzC6Nez6u5dvA/GXb2jPv2aUhp92fqPkXEzFyCkNXyhgAAAAASUVORK5CYII=
// @match        https://steamcommunity.com/*
// @match        https://store.steampowered.com/points/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      store.steampowered.com
// @connect      steamcommunity.com
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    // =================================================================
    // This is the slot-registry version of the background swapper. The
    // machinery (grab, peek, clear, presets, auto-reapply, cross-tab
    // sync, undo, validation) no longer knows what a "background" is —
    // it loops over whatever slots are registered. Adding the avatar
    // frame later is a slot definition, not a new subsystem.
    //
    // Shipping with ONLY the background slot on purpose: if this behaves
    // identically to 9.11, the abstraction fits.
    // =================================================================

    const SCRIPT_VERSION = '1.59';
    const STATE_KEY = 'ppApplied';
    const PRESETS_KEY = 'ppPresets';
    const AUTO_KEY = 'ppAuto';
    const CONFIRM_KEY = 'ppConfirmDelete';
    const KEYS_KEY = 'ppNumberKeys';
    const UI_KEY = 'ppUi';
    const BACKUP_KEY = 'ppEraseBackup';
    const APP_NAMES_KEY = 'ppAppNames';
    const EVERYWHERE_KEY = 'ppApplyEverywhere';
    const DRAFT_KEY = 'ppDraft';
    const WRITE_TAG_KEY = 'ppWriteTag';     // extension only; see store.subscribe
    const HIDDEN_KEY = 'ppHidden';          // extension only: the toolbar button

    // ---------------- platform ----------------
    //
    // Everything that differs between the userscript (Tampermonkey's GM_*)
    // and the extension (chrome.*) lives in this section: storage, requests
    // to Steam's other origin, and the clipboard. The rest of the file runs
    // unchanged in both, so a fix is made once. The extension loads this
    // same file as its content script; see manifest.json.

    const HAS_CHROME_STORAGE = typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;
    const HAS_EXTENSION_RUNTIME = typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;

    // Identifies this page load's writes, so its own subscribers can skip them.
    const INSTANCE_ID = Math.random().toString(36).slice(2);
    let writeSeq = 0;

    // Reloading or updating the extension cuts off the copy already running
    // in each open tab: its panel stays on the page, but every chrome.* call
    // throws "Extension context invalidated", and Chrome doesn't inject the
    // new copy until the tab reloads. That's expected, not a fault, so it's
    // not a warning (Chrome lists those on the Errors page); the panel says
    // to reload instead, once.
    let onContextLost = null;    // set by the panel
    let contextLostReported = false;

    function contextLost(e) {
        if (!HAS_EXTENSION_RUNTIME) return false;
        if (!chrome.runtime || !chrome.runtime.id) return true;
        return /context invalidated/i.test(String((e && e.message) || e));
    }

    function reportContextLost() {
        if (contextLostReported) return;
        contextLostReported = true;
        console.log('[previewer] the extension was reloaded or updated; this tab needs a reload');
        if (onContextLost) onContextLost();
    }

    const store = {
        async get(key, fallback = '') {
            try {
                if (typeof GM_getValue !== 'undefined') return GM_getValue(key, fallback);
                if (HAS_CHROME_STORAGE) {
                    const res = await chrome.storage.local.get(key);
                    return (key in res) ? res[key] : fallback;
                }
                const v = localStorage.getItem(key);
                return v === null ? fallback : v;
            } catch (e) {
                if (contextLost(e)) reportContextLost();
                else console.warn('[previewer] storage read failed', e);
                return fallback;
            }
        },
        async set(key, value) {
            try {
                if (typeof GM_setValue !== 'undefined') return GM_setValue(key, value);
                if (HAS_CHROME_STORAGE) {
                    // One set() is one onChanged event, so the tag arrives
                    // with the value it labels. The counter makes every tag
                    // new: an unchanged tag would be left out of the event.
                    // Awaited, or a failure would escape this catch.
                    await chrome.storage.local.set({
                        [key]: value,
                        [WRITE_TAG_KEY]: INSTANCE_ID + ':' + (++writeSeq),
                    });
                    return;
                }
                localStorage.setItem(key, value);
            } catch (e) {
                if (contextLost(e)) reportContextLost();
                else console.warn('[previewer] storage write failed', e);
            }
        },
        subscribe(key, callback) {
            try {
                if (typeof GM_addValueChangeListener !== 'undefined') {
                    GM_addValueChangeListener(key, (name, oldValue, newValue, remote) => {
                        if (remote) callback(newValue);
                    });
                    return;
                }
                // Unlike GM's listener, onChanged has no "remote" flag: it
                // also reports this page's own writes, which would re-run the
                // cross-tab handlers on the tab that just made the change.
                // The write tag says who wrote it.
                if (HAS_CHROME_STORAGE && chrome.storage.onChanged) {
                    chrome.storage.onChanged.addListener((changes, area) => {
                        if (area !== 'local' || !(key in changes)) return;
                        const tag = changes[WRITE_TAG_KEY];
                        if (tag && String(tag.newValue).startsWith(INSTANCE_ID + ':')) return;
                        callback(changes[key].newValue);
                    });
                    return;
                }
                window.addEventListener('storage', (e) => {
                    if (e.key === key) callback(e.newValue);
                });
            } catch (e) {
                console.warn('[previewer] could not subscribe to', key, e);
            }
        },
    };

    // GM_xmlhttpRequest rather than fetch: the store API and the bundle
    // preview are cross-origin from wherever we're running, and neither is
    // reliably CORS-friendly. An extension's content script is bound by the
    // page's CORS too, so there the request goes to background.js, which
    // isn't. Resolves '' on any failure.
    function requestText(url, timeout = 10000) {
        return new Promise((resolve) => {
            if (typeof GM_xmlhttpRequest !== 'undefined') {
                GM_xmlhttpRequest({
                    method: 'GET', url,
                    onload: (res) => resolve(res.responseText || ''),
                    onerror: () => resolve(''),
                    ontimeout: () => resolve(''),
                    timeout,
                });
                return;
            }
            if (HAS_EXTENSION_RUNTIME) {
                const lost = (e) => { if (contextLost(e)) reportContextLost(); resolve(''); };
                try {
                    chrome.runtime.sendMessage({ type: 'fetchText', url, timeout })
                        .then(res => resolve((res && res.text) || ''))
                        .catch(lost);
                } catch (e) {
                    lost(e);    // a cut-off context throws before returning a promise
                }
                return;
            }
            fetch(url, { credentials: 'omit' })
                .then(res => res.text()).then(resolve).catch(() => resolve(''));
        });
    }

    async function requestJson(url) {
        try { return JSON.parse(await requestText(url, 8000)); } catch (e) { return null; }
    }

    async function writeClipboard(text) {
        if (typeof GM_setClipboard !== 'undefined') { GM_setClipboard(text, 'text'); return; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed; opacity:0; pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
    }

    // The toolbar button (extension only). background.js forwards each click
    // here, and the panel says what a click does once it exists. Until then,
    // or on a Steam page with no panel, the reply says so and the button
    // shows it rather than doing nothing.
    let toolbarHandler = null;
    function onToolbarClick(handler) { toolbarHandler = handler; }

    if (HAS_EXTENSION_RUNTIME) {
        chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
            if (!msg || msg.type !== 'togglePanel') return false;
            if (!toolbarHandler) { sendResponse({ ok: false }); return false; }
            Promise.resolve(toolbarHandler())
                .then(hidden => sendResponse({ ok: true, hidden }))
                .catch(() => sendResponse({ ok: false }));
            return true;
        });
    }

    // Lets the toolbar button show "off" on tabs where the panel is hidden.
    function reportPanelHidden(hidden) {
        if (!HAS_EXTENSION_RUNTIME) return;
        try {
            chrome.runtime.sendMessage({ type: 'panelState', hidden }).catch(() => {});
        } catch (e) {
            if (contextLost(e)) reportContextLost();
        }
    }

    // ---------------- url helpers ----------------


    function urlFromCssValue(value) {
        const m = /url\(\s*["']?(.*?)["']?\s*\)/.exec(value || '');
        return m ? m[1] : '';
    }

    function normalizeUrl(raw) {
        let url = (raw || '').trim();
        if (!url) return '';
        if (/^\/\//.test(url)) return 'https:' + url;
        if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
        if (/^[^\s/]+\.[^\s/]+\//.test(url) || /^[^\s/]+\.[^\s/]+$/.test(url)) {
            return 'https://' + url;
        }
        return url;
    }

    function toHttps(url) { return url ? url.replace(/^http:/i, 'https:') : url; }

    function urlProblem(url) {
        if (!/^https?:\/\//i.test(url)) {
            return 'That doesn\u2019t look like a web address. It should start with https://';
        }
        return null;
    }

    function looksLikeVideo(url) { return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url); }
    function looksLikeImage(url) { return /\.(jpe?g|png|gif|webp|avif|bmp)(\?|#|$)/i.test(url); }

    // ---------------- slot values ----------------
    //
    // A slot value is { kind: 'image', url } or
    // { kind: 'video', mp4, webm, poster }. Slots declare which kinds
    // they accept; the panel builds its fields from that.

    const KIND_FIELDS = {
        image: [{ key: 'url', placeholder: 'Image URL' }],
        video: [
            { key: 'mp4', placeholder: 'Video URL (.mp4)' },
            { key: 'webm', placeholder: 'Video URL (.webm, optional)' },
            { key: 'poster', placeholder: 'Poster image URL (optional)' },
        ],
        // A theme isn't a URL — it's a body class plus a set of CSS variables,
        // so it has no editable fields and is grab-only.
        theme: [],
    };

    // A tiled background carries how Steam sized its tiles, e.g. "25% auto".
    // It goes into style.setProperty, so only plain lengths get through.
    const TILE_SIZE = /^[\d.]+(%|px)( (auto|[\d.]+(%|px)))?$/;

    function cleanTile(tile) {
        const size = tile && typeof tile.size === 'string' ? tile.size.trim() : '';
        return TILE_SIZE.test(size) ? { size } : null;
    }

    function normalizeValue(value) {
        if (!value || !value.kind) return null;
        if (value.kind === 'theme') {
            const vars = (value.vars && typeof value.vars === 'object') ? value.vars : {};
            const bodyClass = typeof value.bodyClass === 'string' ? value.bodyClass.trim() : '';
            if (!bodyClass && !Object.keys(vars).length) return null;
            const appid = typeof value.appid === 'string' ? value.appid : '';
            const thumb = typeof value.thumb === 'string' ? value.thumb : '';
            return { kind: 'theme', bodyClass, appid, thumb, vars, label: value.label || bodyClass };
        }
        if (value.kind === 'image') {
            const url = normalizeUrl(value.url);
            if (!url) return null;
            const tile = cleanTile(value.tile);
            return tile ? { kind: 'image', url, tile } : { kind: 'image', url };
        }
        if (value.kind === 'video') {
            const mp4 = normalizeUrl(value.mp4);
            const webm = normalizeUrl(value.webm);
            const poster = normalizeUrl(value.poster);
            return (mp4 || webm) ? { kind: 'video', mp4, webm, poster } : null;
        }
        return null;
    }

    // Returns an error string, or null when the value can be applied.
    function validateValue(value) {
        if (!value) return 'Nothing to apply.';
        if (value.kind === 'theme') return null;
        if (value.kind === 'image') {
            const problem = urlProblem(value.url);
            if (problem) return problem;
            if (looksLikeVideo(value.url)) {
                return 'That looks like a video file \u2014 switch that slot to Video.';
            }
            return null;
        }
        for (const [label, candidate] of [['mp4', value.mp4], ['webm', value.webm]]) {
            if (!candidate) continue;
            const problem = urlProblem(candidate);
            if (problem) return 'The .' + label + ' link: ' + problem.charAt(0).toLowerCase() + problem.slice(1);
            if (looksLikeImage(candidate)) {
                return 'The ' + label + ' URL looks like an image \u2014 use Image for stills.';
            }
        }
        return null;
    }

    function valueStill(value) {
        if (!value) return '';
        if (value.kind === 'theme') {
            if (value.thumb) return value.thumb;
            const appid = themeAppId(value);
            return appid ? capsuleUrls(appid)[0] : '';
        }
        return value.kind === 'image' ? value.url : (value.poster || '');
    }

    function valueClip(value) {
        if (!value || value.kind !== 'video') return '';
        return value.mp4 || value.webm || '';
    }

    function sameValue(a, b) {
        if (!a || !b || a.kind !== b.kind) return false;
        if (a.kind === 'theme') {
            // Key by key, not JSON.stringify: a bundle grab parses the
            // variables in stylesheet order, a profile grab in THEME_VARS
            // order, and the same theme must compare equal either way.
            const av = a.vars || {};
            const bv = b.vars || {};
            const names = Object.keys(av);
            return a.bodyClass === b.bodyClass &&
                names.length === Object.keys(bv).length &&
                names.every(name => av[name] === bv[name]);
        }
        if (a.kind === 'image') return (a.url || '') === (b.url || '');
        if (a.mp4 && a.mp4 === b.mp4) return true;
        if (a.webm && a.webm === b.webm) return true;
        // mp4-only and webm-only copies of one clip share no URL at all;
        // the poster is the link between them.
        if (a.poster && a.poster === b.poster) return true;
        return false;
    }

    function mergeValue(existing, incoming) {
        if (!existing || existing.kind !== 'video' || !incoming || incoming.kind !== 'video') return false;
        let changed = false;
        for (const key of ['mp4', 'webm', 'poster']) {
            if (!existing[key] && incoming[key]) { existing[key] = incoming[key]; changed = true; }
        }
        return changed;
    }

    // ---------------- shared DOM helpers ----------------

    function hasVisibleBg(cs) {
        const img = cs.backgroundImage;
        if (img && img !== 'none') return true;
        const m = (cs.backgroundColor || '').match(/rgba?\(([^)]+)\)/);
        if (!m) return false;
        const parts = m[1].split(',').map(s => parseFloat(s));
        const alpha = parts.length > 3 ? parts[3] : 1;
        return alpha > 0;
    }

    function neutralizeAncestors(el, store_) {
        restoreAncestors(store_);
        let node = el;
        while (node && node.nodeType === 1 && node !== document.body) {
            const cs = window.getComputedStyle(node);
            if (hasVisibleBg(cs)) {
                store_.push({
                    el: node,
                    color: node.style.getPropertyValue('background-color'),
                    colorPriority: node.style.getPropertyPriority('background-color'),
                    image: node.style.getPropertyValue('background-image'),
                    imagePriority: node.style.getPropertyPriority('background-image'),
                });
                node.style.setProperty('background-color', 'transparent', 'important');
                node.style.setProperty('background-image', 'none', 'important');
            }
            node = node.parentElement;
        }
    }

    function restoreAncestors(store_) {
        for (const rec of store_) {
            rec.el.style.removeProperty('background-color');
            rec.el.style.removeProperty('background-image');
            if (rec.color) rec.el.style.setProperty('background-color', rec.color, rec.colorPriority);
            if (rec.image) rec.el.style.setProperty('background-image', rec.image, rec.imagePriority);
        }
        store_.length = 0;
    }

    // A <video> pauses when removed from the DOM and does not resume on
    // re-insertion. Both Clear and Peek put the page's own animation back.
    function resumeVideoIn(node) {
        if (!node) return;
        const video = node.querySelector ? node.querySelector('video') : null;
        if (!video) return;
        const pr = video.play();
        if (pr && pr.catch) {
            pr.catch(() => {
                try { video.load(); } catch (e) {}
                const retry = video.play();
                if (retry && retry.catch) retry.catch(() => {});
            });
        }
    }

    // Tiled backgrounds (Points Shop, 2026): Steam repeats the image at less
    // than the element's width. "repeat" alone proves nothing, since it's the
    // CSS default, so the tile must also be narrower than the box. Measured on
    // a 512x512 tile's shop preview: size "25% auto", repeat "repeat", in a
    // 716px box. Normal profile backgrounds report no-repeat.
    function tileStyleOf(el) {
        const cs = window.getComputedStyle(el);
        if (!cs.backgroundRepeat || /^no-repeat/.test(cs.backgroundRepeat)) return null;
        const first = (cs.backgroundSize || '').split(/\s+/)[0];
        const pct = /^([\d.]+)%$/.exec(first);
        const px = /^([\d.]+)px$/.exec(first);
        const narrower = pct ? parseFloat(pct[1]) < 100
            : px ? parseFloat(px[1]) < el.getBoundingClientRect().width
            : false;
        return narrower ? cleanTile({ size: cs.backgroundSize }) : null;
    }

    // The last strategy each slot matched, or 'none': the first thing to read
    // in a "Report a problem" issue when Steam renames something.
    const strategyHits = {};

    function findByStrategies(strategies, slotId) {
        for (const strategy of strategies) {
            let el = null;
            try { el = strategy.find(); } catch (e) { /* try the next one */ }
            if (el) {
                console.log('[previewer] ' + slotId + ' found via:', strategy.name);
                strategyHits[slotId] = strategy.name;
                return el;
            }
        }
        strategyHits[slotId] = 'none';
        // A log, not a warning: a profile with no frame or no background is
        // normal, and Chrome lists every content-script warning on the
        // extension's Errors page, where it reads as a fault.
        console.log('[previewer] no strategy matched for slot:', slotId);
        return null;
    }

    // =================================================================
    // Slot definitions
    // =================================================================

    const BASE_CLASS = 'no_header profile_page has_profile_background';

    // MediaError codes: what the console gets, and what the user reads.
    const MEDIA_ERRORS = {
        1: ['ABORTED', 'The background video stopped loading. Try applying it again.'],
        2: ['NETWORK', 'The background video couldn\u2019t be downloaded. Check your connection, or the link.'],
        3: ['DECODE', 'The background video file is damaged, or in a format the browser can\u2019t play.'],
        4: ['SRC_NOT_SUPPORTED', 'The background video didn\u2019t load. Check the link: the browser can\u2019t play what it points to.'],
    };

    const backgroundSlot = {
        id: 'background',
        label: 'Background',
        kinds: ['image', 'video'],
        wrapperId: 'pp-video-background',

        strategies: [
            {
                name: 'innermost .no_header containing .profile_header_bg',
                find() {
                    for (const el of document.querySelectorAll('.no_header')) {
                        if (!el.querySelector('.no_header') && el.querySelector('.profile_header_bg')) return el;
                    }
                    return null;
                },
            },
            {
                name: 'parent of .profile_header_bg',
                find() {
                    const bg = document.querySelector('.profile_header_bg');
                    return bg ? bg.parentElement : null;
                },
            },
            {
                name: 'element with inline Steam asset background-image',
                find() {
                    for (const el of document.querySelectorAll('[style*="background-image"]')) {
                        const style = el.getAttribute('style') || '';
                        if (/community_assets|images\/items/i.test(style)) return el;
                    }
                    return null;
                },
            },
            {
                name: '.profile_page.has_profile_background',
                find() { return document.querySelector('.profile_page.has_profile_background'); },
            },
            {
                name: 'last .no_header (fallback)',
                find() {
                    const c = document.querySelectorAll('.no_header');
                    return c[c.length - 1] || null;
                },
            },
        ],

        find() { return findByStrategies(this.strategies, this.id); },

        // What the page itself is showing, captured before anything is touched.
        snapshot() {
            const snap = { value: null, meta: {} };
            const el = this.find();

            if (el) {
                const cs = window.getComputedStyle(el);
                const image = urlFromCssValue(el.style.backgroundImage) || urlFromCssValue(cs.backgroundImage);
                // Stripping the theme classes on apply also drops their
                // background-size, so keep it and put it back explicitly.
                snap.meta.imageStyle = {
                    size: cs.backgroundSize,
                    position: cs.backgroundPosition,
                    repeat: cs.backgroundRepeat,
                    attachment: cs.backgroundAttachment,
                    origin: cs.backgroundOrigin,
                    clip: cs.backgroundClip,
                };
                const rect = el.getBoundingClientRect();
                snap.meta.targetRect = {
                    width: Math.round(rect.width), height: Math.round(rect.height),
                    top: Math.round(rect.top), left: Math.round(rect.left),
                };
                if (image) {
                    snap.value = { kind: 'image', url: image };
                    const tile = tileStyleOf(el);
                    if (tile) snap.value.tile = tile;
                }
            }

            const themeWrapper = document.querySelector('.profile_animated_background');
            if (themeWrapper) {
                const ws = window.getComputedStyle(themeWrapper);
                const wr = themeWrapper.getBoundingClientRect();
                snap.meta.themeVideoBox = {
                    position: ws.position, top: ws.top, left: ws.left,
                    width: ws.width, height: ws.height, transform: ws.transform,
                    zIndex: ws.zIndex, overflow: ws.overflow,
                    rect: { width: Math.round(wr.width), height: Math.round(wr.height),
                            top: Math.round(wr.top), left: Math.round(wr.left) },
                };
            }

            const video = document.querySelector('.profile_animated_background video');
            if (video) {
                const vs = window.getComputedStyle(video);
                const vr = video.getBoundingClientRect();
                snap.meta.themeVideoStyle = {
                    objectFit: vs.objectFit, objectPosition: vs.objectPosition,
                    width: vs.width, height: vs.height, position: vs.position,
                    top: vs.top, left: vs.left, transform: vs.transform,
                    intrinsic: (video.videoWidth || 0) + 'x' + (video.videoHeight || 0),
                    rect: { width: Math.round(vr.width), height: Math.round(vr.height),
                            top: Math.round(vr.top), left: Math.round(vr.left) },
                };
                const clip = { kind: 'video', mp4: '', webm: '', poster: video.getAttribute('poster') || '' };
                for (const source of video.querySelectorAll('source')) {
                    const src = source.getAttribute('src') || '';
                    const type = source.getAttribute('type') || '';
                    if (/\.webm/i.test(src) || type.includes('webm')) clip.webm = clip.webm || src;
                    else if (/\.mp4/i.test(src) || type.includes('mp4')) clip.mp4 = clip.mp4 || src;
                }
                if (!clip.mp4 && !clip.webm && video.currentSrc) clip.mp4 = video.currentSrc;
                if (clip.mp4 || clip.webm) snap.value = clip;
            }

            return snap;
        },

        capture(state, el) {
            if (state.original) return;
            const animatedBg = el.querySelector(':scope > .profile_animated_background');
            state.original = {
                className: el.className,
                styleCssText: el.style.cssText,
                animatedBgNode: animatedBg || null,
                animatedBgNextSibling: animatedBg ? animatedBg.nextSibling : null,
            };
        },

        removeInjected() {
            const existing = document.getElementById(this.wrapperId);
            if (existing) existing.remove();
        },

        apply(state, value, meta, report) {
            const el = this.find();
            if (!el) return { ok: false, message: 'Couldn\u2019t find this profile\u2019s background area. Steam may have changed its page layout.' };

            state.targetEl = el;
            this.capture(state, el);
            this.removeInjected();

            const themeBg = el.querySelector(':scope > .profile_animated_background');
            if (themeBg) themeBg.remove();

            el.className = BASE_CLASS;
            el.style.cssText = '';

            if (value.kind === 'image') {
                restoreAncestors(state.neutralized);
                el.style.cssText = `background-image: url('${value.url}');`;

                const themeStyle = (meta && meta.imageStyle) || {};
                const usableSize = themeStyle.size && themeStyle.size !== 'auto';
                // A tile stretched to full width is the "too zoomed in" bug:
                // repeat it at the size Steam drew it where it was grabbed.
                const tile = value.tile;
                el.style.setProperty('background-size', tile ? tile.size : (usableSize ? themeStyle.size : '100%'));
                el.style.setProperty('background-position', usableSize ? themeStyle.position : '50% 0');
                el.style.setProperty('background-attachment', themeStyle.attachment || 'scroll');
                el.style.setProperty('background-repeat', tile ? 'repeat' : 'no-repeat');
                if (themeStyle.origin) el.style.setProperty('background-origin', themeStyle.origin);
                if (themeStyle.clip) el.style.setProperty('background-clip', themeStyle.clip);

                const applied = urlFromCssValue(window.getComputedStyle(el).backgroundImage);
                if (!applied) {
                    return { ok: false, message: 'The background didn\u2019t take: the page still shows no image. Reload the page and try again.' };
                }
                if (applied.split('/').pop() !== value.url.split('/').pop()) {
                    return { ok: false, message: 'The page\u2019s own background is still showing over this one. Reload the page and try again.' };
                }
                this.probe(state, value, report);
                return { ok: true };
            }

            return this.applyVideo(state, value, report, false);
        },

        probe(state, value, report) {
            const url = value.url;
            const current = () => state.active && state.active.kind === 'image' && state.active.url === url;
            const probe = new Image();
            probe.onerror = () => {
                if (!current()) return;
                if (/^http:\/\//i.test(url)) {
                    const secure = toHttps(url);
                    const retry = new Image();
                    retry.onload = () => {
                        if (!current()) return;
                        report({ ok: true, reapply: { kind: 'image', url: secure } });
                    };
                    retry.onerror = () => {
                        if (!current()) return;
                        report({ ok: false, message: 'That URL didn\u2019t load as an image \u2014 check the link.' });
                    };
                    retry.src = secure;
                    return;
                }
                report({ ok: false, message: 'That URL didn\u2019t load as an image \u2014 check the link.' });
            };
            probe.src = url;
        },

        // Geometry mirrors what Steam does, measured from a live themed page:
        // an absolute, full-height wrapper with overflow hidden, containing a
        // video left at its NATURAL size, top-anchored and centred.
        applyVideo(state, value, report, httpsRetried) {
            const el = state.targetEl;
            const wrapper = document.createElement('div');
            wrapper.id = this.wrapperId;
            wrapper.style.setProperty('position', 'absolute', 'important');
            wrapper.style.setProperty('top', '0', 'important');
            wrapper.style.setProperty('left', '0', 'important');
            wrapper.style.setProperty('width', '100%', 'important');
            wrapper.style.setProperty('height', '100%', 'important');
            wrapper.style.setProperty('overflow', 'hidden', 'important');
            wrapper.style.setProperty('pointer-events', 'none', 'important');
            wrapper.style.setProperty('background', 'transparent', 'important');
            wrapper.style.setProperty('z-index', '-1', 'important');

            const video = document.createElement('video');
            video.autoplay = true;
            video.muted = true;
            video.defaultMuted = true;
            video.loop = true;
            video.playsInline = true;
            video.setAttribute('muted', '');
            video.setAttribute('playsinline', '');
            if (value.poster) video.poster = value.poster;
            video.style.setProperty('position', 'absolute', 'important');
            video.style.setProperty('top', '0', 'important');
            video.style.setProperty('left', '50%', 'important');
            video.style.setProperty('transform', 'translateX(-50%)', 'important');
            video.style.setProperty('object-fit', 'contain', 'important');
            video.style.setProperty('display', 'block', 'important');
            video.style.setProperty('width', '100%', 'important');
            video.style.setProperty('height', 'auto', 'important');

            video.addEventListener('loadedmetadata', () => {
                if (video.videoWidth && video.videoHeight) {
                    video.style.setProperty('width', video.videoWidth + 'px', 'important');
                    video.style.setProperty('height', video.videoHeight + 'px', 'important');
                }
                console.log('[previewer] video natural size:', video.videoWidth + 'x' + video.videoHeight);
            });
            video.addEventListener('error', () => {
                const usesHttp = /^http:\/\//i.test(value.mp4 || '') || /^http:\/\//i.test(value.webm || '');
                if (usesHttp && !httpsRetried) {
                    this.removeInjected();
                    this.applyVideo(state, {
                        kind: 'video',
                        mp4: toHttps(value.mp4), webm: toHttps(value.webm), poster: toHttps(value.poster),
                    }, report, true);
                    return;
                }
                const code = video.error ? video.error.code : 0;
                const known = MEDIA_ERRORS[code];
                console.log('[previewer] background video error', code, known ? known[0] : 'unknown');
                report({ ok: false, message: known ? known[1] : 'The background video couldn\u2019t play.' });
            });

            if (value.webm) {
                const s = document.createElement('source');
                s.src = value.webm;
                s.type = 'video/webm';
                video.appendChild(s);
            }
            if (value.mp4) {
                const s = document.createElement('source');
                s.src = value.mp4;
                s.type = 'video/mp4';
                video.appendChild(s);
            }

            wrapper.appendChild(video);
            el.insertBefore(wrapper, el.firstChild);
            neutralizeAncestors(el, state.neutralized);

            const rect = wrapper.getBoundingClientRect();
            if (!wrapper.isConnected || rect.width < 1 || rect.height < 1) {
                return { ok: false, message: 'Couldn\u2019t make room for the background video on this page. Reload the page and try again.' };
            }

            video.load();
            const pr = video.play();
            if (pr && pr.catch) pr.catch(err => {
                // AbortError isn't a block: play() was interrupted because
                // this video was replaced or removed before it started, as
                // when flicking through presets. Nothing to tell anyone.
                if (!video.isConnected || (err && err.name === 'AbortError')) {
                    console.log('[previewer] background video start interrupted', err && err.name);
                    return;
                }
                report({ ok: false, message: 'The browser blocked the background video from playing' +
                    ' (an autoplay setting), so it may show as a still image.' });
            });
            return { ok: true };
        },

        verify(state, value) {
            if (!state.targetEl || !state.targetEl.isConnected) return false;
            if (value.kind === 'video') {
                const wrapper = document.getElementById(this.wrapperId);
                return !!(wrapper && wrapper.isConnected);
            }
            const applied = urlFromCssValue(window.getComputedStyle(state.targetEl).backgroundImage);
            if (!applied) return false;
            return applied.split('/').pop() === (value.url || '').split('/').pop();
        },

        restore(state) {
            this.removeInjected();
            restoreAncestors(state.neutralized);
            if (!state.targetEl || !state.original) return;

            state.targetEl.className = state.original.className;
            state.targetEl.style.cssText = state.original.styleCssText;

            const node = state.original.animatedBgNode;
            if (node) {
                const next = state.original.animatedBgNextSibling;
                if (next && next.parentNode === state.targetEl) state.targetEl.insertBefore(node, next);
                else state.targetEl.insertBefore(node, state.targetEl.firstChild);
                resumeVideoIn(node);
            }
        },

        // Peek hides our video rather than destroying it, so releasing is
        // instant instead of a reload.
        peekOut(state) {
            if (!state.targetEl || !state.original) return null;
            const memo = { className: state.targetEl.className, cssText: state.targetEl.style.cssText };
            const wrapper = document.getElementById(this.wrapperId);
            if (wrapper) {
                wrapper.style.setProperty('display', 'none', 'important');
                memo.hadVideo = true;
            }
            restoreAncestors(state.neutralized);
            state.targetEl.className = state.original.className;
            state.targetEl.style.cssText = state.original.styleCssText;
            if (state.original.animatedBgNode && !state.original.animatedBgNode.isConnected) {
                state.targetEl.insertBefore(state.original.animatedBgNode, state.targetEl.firstChild);
                resumeVideoIn(state.original.animatedBgNode);
                memo.reinserted = true;
            }
            return memo;
        },

        peekIn(state, memo) {
            if (!memo) return;
            if (memo.reinserted && state.original && state.original.animatedBgNode) {
                state.original.animatedBgNode.remove();
            }
            if (state.targetEl) {
                state.targetEl.className = memo.className;
                state.targetEl.style.cssText = memo.cssText;
            }
            if (memo.hadVideo) {
                const wrapper = document.getElementById(this.wrapperId);
                if (wrapper) wrapper.style.removeProperty('display');
                if (state.targetEl) neutralizeAncestors(state.targetEl, state.neutralized);
            }
        },
    };

    // ---------------- picture/img swapping ----------------
    //
    // Steam serves avatars and frames as <picture> with two <source>
    // elements and an <img>. A matching <source> beats the <img>, so
    // setting img.src alone changes nothing visible — every srcset has to
    // be overridden too. The avatar's <img> carries only srcset and no
    // src at all, so a src-only swap would fail twice over.

    function imgOf(el) {
        if (!el) return null;
        return el.tagName === 'IMG' ? el : el.querySelector('img');
    }

    function sourcesOf(el) {
        if (!el || el.tagName === 'IMG') return [];
        return Array.from(el.querySelectorAll('source'));
    }

    function captureImageSources(el) {
        const img = imgOf(el);
        const sources = sourcesOf(el);
        return {
            el, img, sources,
            imgSrc: img ? img.getAttribute('src') : null,
            imgSrcset: img ? img.getAttribute('srcset') : null,
            sourceSrcsets: sources.map(source => source.getAttribute('srcset')),
        };
    }

    function setImageSources(el, url) {
        for (const source of sourcesOf(el)) source.setAttribute('srcset', url);
        const img = imgOf(el);
        if (img) {
            img.setAttribute('src', url);
            img.setAttribute('srcset', url);
        }
    }

    function restoreImageSources(memo) {
        if (!memo) return;
        memo.sources.forEach((source, i) => {
            const value = memo.sourceSrcsets[i];
            if (value === null) source.removeAttribute('srcset');
            else source.setAttribute('srcset', value);
        });
        if (memo.img) {
            if (memo.imgSrc === null) memo.img.removeAttribute('src');
            else memo.img.setAttribute('src', memo.imgSrc);
            if (memo.imgSrcset === null) memo.img.removeAttribute('srcset');
            else memo.img.setAttribute('srcset', memo.imgSrcset);
        }
    }

    function currentImageUrl(el) {
        const img = imgOf(el);
        if (img) {
            const src = img.getAttribute('src');
            if (src) return src;
            const srcset = img.getAttribute('srcset');
            if (srcset) return srcset.split(',')[0].trim().split(/\s+/)[0];
            if (img.currentSrc) return img.currentSrc;
        }
        const source = sourcesOf(el).find(s2 => s2.getAttribute('srcset'));
        if (source) return source.getAttribute('srcset').split(',')[0].trim().split(/\s+/)[0];
        return '';
    }

    // Steam serves one avatar at several sizes: name.jpg, name_medium.jpg,
    // name_full.jpg. Strip the suffix and extension and what's left is the
    // asset's identity — shared by every copy of it on the page, and
    // different for every other user's avatar.
    function identityKey(url) {
        if (!url) return '';
        const file = url.split('?')[0].split('#')[0].split('/').pop();
        if (!file) return '';
        return file.replace(/\.[a-z0-9]+$/i, '').replace(/_(full|medium|small)$/i, '');
    }

    function sameFile(a, b) {
        if (!a || !b) return false;
        return a.split('?')[0].split('/').pop() === b.split('?')[0].split('/').pop();
    }

    // Shared behaviour for the avatar and avatar-frame slots: both are a
    // <picture> to be swapped in place, differing only in how they're found
    // and whether they can be created when absent.
    const pictureSlotBase = {
        kinds: ['image'],

        find() { return findByStrategies(this.strategies, this.id); },

        snapshot() {
            const el = this.find();
            if (!el) return { value: null, meta: {} };
            const url = currentImageUrl(el);
            return { value: url ? { kind: 'image', url } : null, meta: {} };
        },

        // Every copy of this asset on the page, found by identity rather
        // than by location: no extra selectors to break, and other people's
        // avatars in comments and friend lists are left alone.
        collectTargets(state) {
            let primary = this.find();
            if (!primary && this.create) primary = this.create(state);
            if (!primary) return null;

            const targets = [primary];
            const key = identityKey(currentImageUrl(primary));
            if (key) {
                for (const img of document.querySelectorAll('img')) {
                    if (img.closest('#pp-panel')) continue;      // our own thumbnails
                    if (!this.accepts(img)) continue;
                    const container = this.containerFor(img);
                    if (!container || targets.indexOf(container) !== -1) continue;
                    if (identityKey(currentImageUrl(container)) !== key) continue;
                    targets.push(container);
                }
            }

            state.targets = targets;
            state.targetEl = primary;
            // Captured now, while everything still shows the page's own asset.
            state.original = targets.map(el => captureImageSources(el));
            return targets;
        },

        ensureTargets(state) {
            const usable = state.targets && state.targets.length
                && state.targets.every(el => el.isConnected);
            return usable ? state.targets : this.collectTargets(state);
        },

        apply(state, value, meta, report) {
            const targets = this.ensureTargets(state);
            if (!targets) return { ok: false, message: this.missingMessage };
            for (const el of targets) setImageSources(el, value.url);

            // Report a load failure rather than leaving a broken image.
            const probe = new Image();
            probe.onerror = () => {
                if (!state.active || state.active.url !== value.url) return;
                report({ ok: false, message: this.label + ': that URL didn\u2019t load as an image.' });
            };
            probe.src = value.url;

            return { ok: true };
        },

        verify(state, value) {
            if (!state.targetEl || !state.targetEl.isConnected) return false;
            return sameFile(currentImageUrl(state.targetEl), value.url);
        },

        restore(state) {
            for (const memo of (state.original || [])) restoreImageSources(memo);
            if (state.created && state.targetEl && state.targetEl.isConnected) {
                state.targetEl.remove();
            }
            state.created = false;
            state.targets = null;
        },

        peekOut(state) {
            if (!state.targets || !state.targets.length) return null;
            for (const memo of (state.original || [])) restoreImageSources(memo);
            if (state.created && state.targetEl) {
                state.targetEl.style.setProperty('display', 'none', 'important');
            }
            return { swapped: true };
        },

        peekIn(state, memo) {
            if (!memo || !state.active || !state.targets) return;
            if (state.created && state.targetEl) state.targetEl.style.removeProperty('display');
            for (const el of state.targets) setImageSources(el, state.active.url);
        },
    };

    // Everything avatar-related must be looked up inside the profile header.
    // Page-wide fallbacks were grabbing the VIEWER's own frame from the global
    // header bar when the profile being viewed had none.
    function profileHeaderRoot() {
        return document.querySelector('.profile_header')
            || document.querySelector('.playerAvatar.profile_header_size')
            || null;
    }

    const avatarFrameSlot = Object.assign({}, pictureSlotBase, {
        id: 'avatarFrame',
        label: 'Avatar frame',
        missingMessage: 'Couldn\u2019t find anywhere to put an avatar frame on this page.',

        accepts(img) { return !!img.closest('.profile_avatar_frame'); },
        containerFor(img) { return img.closest('.profile_avatar_frame'); },

        strategies: [
            {
                name: 'header avatar .profile_avatar_frame',
                find() { return document.querySelector('.playerAvatar.profile_header_size .profile_avatar_frame'); },
            },
            {
                // Scoped to the header: an unscoped query returns the viewer's
                // own frame from the site header or a comment avatar.
                name: '.profile_header .profile_avatar_frame',
                find() {
                    const root = profileHeaderRoot();
                    return root ? root.querySelector('.profile_avatar_frame') : null;
                },
            },
        ],

        // A profile with no frame equipped has no element to swap, so make
        // one. Same class name, so Steam's own CSS positions it.
        create(state) {
            const root = profileHeaderRoot();
            const host = document.querySelector('.playerAvatar.profile_header_size .playerAvatarAutoSizeInner')
                || (root ? root.querySelector('.playerAvatarAutoSizeInner') : null);
            if (!host) return null;
            const frame = document.createElement('div');
            frame.className = 'profile_avatar_frame';
            frame.appendChild(document.createElement('img'));
            host.insertBefore(frame, host.firstChild);
            state.created = true;
            return frame;
        },
    });

    const avatarSlot = Object.assign({}, pictureSlotBase, {
        id: 'avatar',
        label: 'Avatar',
        missingMessage: 'Couldn\u2019t find the profile avatar on this page.',

        accepts(img) { return !img.closest('.profile_avatar_frame'); },
        containerFor(img) { return img.closest('picture') || img; },

        // Header avatar only. Deliberately not every avatar on the page:
        // comments and friend lists show other people, and rewriting them
        // all multiplies the breakage surface for no benefit.
        strategies: [
            {
                name: 'header .playerAvatarAutoSizeInner > picture',
                find() { return document.querySelector('.playerAvatar.profile_header_size .playerAvatarAutoSizeInner > picture'); },
            },
            {
                name: '.profile_header .playerAvatarAutoSizeInner > picture',
                find() {
                    const root = profileHeaderRoot();
                    return root ? root.querySelector('.playerAvatarAutoSizeInner > picture') : null;
                },
            },
            {
                name: 'header avatar img outside the frame',
                find() {
                    const holder = document.querySelector('.playerAvatar.profile_header_size')
                        || profileHeaderRoot();
                    if (!holder) return null;
                    for (const img of holder.querySelectorAll('img')) {
                        if (!img.closest('.profile_avatar_frame')) return img;
                    }
                    return null;
                },
            },
        ],
    });

    // ---------------- mini profile ----------------
    //
    // Unlike the other slots this one has no stable element: the popup is
    // built when you hover a name and rebuilt on every hover, so applying
    // once is useless. A watcher repaints it each time it renders.
    //
    // It also shows whichever user you hovered, so the painter checks the
    // last hovered data-miniprofile id against the profile owner's before
    // touching anything.

    let ownerMiniId = '';
    let lastHoverMiniId = '';

    // Pages can carry an empty .miniprofile_hover placeholder alongside a
    // populated one, so take the one with actual content.
    function miniPopup() {
        const popups = document.querySelectorAll('.miniprofile_hover');
        for (const popup of popups) {
            if (popup.querySelector('.miniprofile_container')) return popup;
        }
        return popups[0] || null;
    }

    function nameplateValueFrom(container) {
        if (!container) return null;
        const video = container.querySelector('video');
        if (video) {
            const clip = { kind: 'video', mp4: '', webm: '', poster: video.getAttribute('poster') || '' };
            for (const source of video.querySelectorAll('source')) {
                const src = source.getAttribute('src') || '';
                const type = source.getAttribute('type') || '';
                if (/\.webm/i.test(src) || type.includes('webm')) clip.webm = clip.webm || src;
                else if (/\.mp4/i.test(src) || type.includes('mp4')) clip.mp4 = clip.mp4 || src;
            }
            if (clip.mp4 || clip.webm) return clip;
        }
        const img = container.querySelector('img');
        const url = img ? (img.getAttribute('src') || '') : '';
        return url ? { kind: 'image', url } : null;
    }

    function waitFor(test, timeoutMs) {
        return new Promise(resolve => {
            const started = Date.now();
            (function poll() {
                if (test()) return resolve(true);
                if (Date.now() - started > timeoutMs) return resolve(false);
                setTimeout(poll, 50);
            })();
        });
    }

    // Ask Steam to build the popup itself, by pretending to hover the name.
    // Hidden with a temporary stylesheet so it doesn't flash open and shut.
    async function forceMiniProfileHover(timeoutMs) {
        const holder = document.querySelector('.playerAvatar.profile_header_size[data-miniprofile]')
            || document.querySelector('[data-miniprofile]');
        if (!holder) return false;

        const style = document.createElement('style');
        style.textContent = '.miniprofile_hover{visibility:hidden !important;}';
        document.head.appendChild(style);

        try {
            lastHoverMiniId = holder.getAttribute('data-miniprofile') || '';
            for (const type of ['mouseover', 'mouseenter']) {
                holder.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
            }
            const ready = await waitFor(() => {
                const popup = miniPopup();
                return !!(popup && popup.querySelector('.miniprofile_nameplatecontainer'));
            }, timeoutMs || 1500);
            for (const type of ['mouseout', 'mouseleave']) {
                holder.dispatchEvent(new MouseEvent(type, {
                    bubbles: true, cancelable: true, view: window, relatedTarget: document.body,
                }));
            }
            return ready;
        } catch (e) {
            console.warn('[previewer] simulated hover failed', e);
            return false;
        } finally {
            setTimeout(() => style.remove(), 300);
        }
    }

    // Fallback: the endpoint Steam builds these from. Undocumented, hence
    // second in line, but it needs no rendering and cannot flash on screen.
    async function fetchMiniProfileValue() {
        if (!ownerMiniId) return null;
        try {
            const url = 'https://steamcommunity.com/miniprofile/' + encodeURIComponent(ownerMiniId)
                + '?origin=' + encodeURIComponent(location.origin);
            const response = await fetch(url, { credentials: 'include' });
            if (!response.ok) return null;
            const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
            return nameplateValueFrom(doc.querySelector('.miniprofile_nameplatecontainer'));
        } catch (e) {
            console.warn('[previewer] mini profile fetch failed', e);
            return null;
        }
    }

    const miniProfileSlot = {
        id: 'miniProfile',
        label: 'Mini profile',
        kinds: ['image', 'video'],

        // Built on hover, not at page load — so its snapshot can't be taken
        // once up front like the others. Grab re-reads it on demand.
        volatile: true,
        emptyHint: 'Couldn\u2019t load your mini profile \u2014 hover your name once, then Grab.',

        find() {
            const popup = miniPopup();
            return popup ? popup.querySelector('.miniprofile_nameplatecontainer') : null;
        },

        snapshot() {
            const container = this.find();
            return { value: nameplateValueFrom(container), meta: {} };
        },

        // Get the mini profile without the user having to hover first. Fetch
        // it the way Steam's own hover does (~5ms), and only then simulate
        // the hover. In the extension the simulated hover never builds the
        // popup, so trying it first cost every Grab all its full 1.5s timeout.
        async ensure() {
            if (this.find()) return null;
            const fetched = await fetchMiniProfileValue();
            if (fetched) return fetched;
            console.log('[previewer] mini profile fetch failed, simulating a hover');
            await forceMiniProfileHover(1500);
            return null;
        },

        apply(state, value) {
            state.active = value;   // paintMiniProfile reads this
            paintMiniProfile();
            return { ok: true };
        },

        // Nothing rendered means nothing to have been clobbered. Without
        // this the auto-reapply watcher would fail three times and pause
        // itself on every page where you never hover a name.
        verify(state, value) {
            const container = this.find();
            if (!container) return true;
            if (value.kind === 'video') {
                // Any source matching either URL counts. Comparing only the
                // first source against only the preferred URL made this fail
                // whenever both formats were present: the check said "not
                // applied", the painter repainted, the repaint woke the
                // observer, and round it went.
                const wanted = [value.mp4, value.webm].filter(Boolean);
                const sources = Array.from(container.querySelectorAll('video source'));
                if (!sources.length) return false;
                return sources.some(source =>
                    wanted.some(url => sameFile(source.getAttribute('src'), url)));
            }
            return sameFile(currentImageUrl(container), value.url);
        },

        restore(state) {
            const memo = state.miniMemo;
            if (memo && memo.container && memo.container.isConnected) {
                memo.container.innerHTML = memo.html;
            }
            state.miniMemo = null;
        },

        peekOut(state) {
            const memo = state.miniMemo;
            if (memo && memo.container && memo.container.isConnected) {
                memo.container.innerHTML = memo.html;
            }
            return { swapped: true };
        },

        peekIn(state) { paintMiniProfile(); },
    };

    function buildNameplate(value) {
        if (value.kind === 'video') {
            const video = document.createElement('video');
            video.className = 'miniprofile_nameplate';
            video.autoplay = true;
            video.muted = true;
            video.defaultMuted = true;
            video.loop = true;
            video.playsInline = true;
            video.setAttribute('muted', '');
            video.setAttribute('playsinline', '');
            if (value.poster) video.poster = value.poster;
            if (value.webm) {
                const source = document.createElement('source');
                source.src = value.webm;
                source.type = 'video/webm';
                video.appendChild(source);
            }
            if (value.mp4) {
                const source = document.createElement('source');
                source.src = value.mp4;
                source.type = 'video/mp4';
                video.appendChild(source);
            }
            return video;
        }
        const img = document.createElement('img');
        img.className = 'miniprofile_nameplate';
        img.src = value.url;
        return img;
    }

    // Returns true if anything was painted.
    function paintMiniProfile() {
        const popup = miniPopup();
        if (!popup) return false;
        if (ownerMiniId && lastHoverMiniId && lastHoverMiniId !== ownerMiniId) return false;

        let painted = false;

        const miniState = slotState.miniProfile;
        const nameplate = miniState && miniState.active;
        const container = popup.querySelector('.miniprofile_nameplatecontainer');
        if (nameplate && container) {
            const already = miniProfileSlot.verify(miniState, nameplate);
            if (!already) {
                // Only capture the original once per container: a repaint
                // would otherwise save our own markup as "the original".
                if (!miniState.miniMemo || miniState.miniMemo.container !== container) {
                    miniState.miniMemo = { container, html: container.innerHTML };
                }
                container.innerHTML = '';
                container.appendChild(buildNameplate(nameplate));
                painted = true;
            }
        }

        // The popup carries its own copies of the avatar and frame, and it
        // didn't exist when those slots collected their targets.
        const frameValue = slotState.avatarFrame && slotState.avatarFrame.active;
        const frameEl = popup.querySelector('.playersection_avatar_frame');
        if (frameValue && frameEl && !sameFile(currentImageUrl(frameEl), frameValue.url)) {
            setImageSources(frameEl, frameValue.url);
            painted = true;
        }

        const avatarValue = slotState.avatar && slotState.avatar.active;
        const avatarEl = popup.querySelector('.playersection_avatar');
        if (avatarValue && avatarEl && !sameFile(currentImageUrl(avatarEl), avatarValue.url)) {
            setImageSources(avatarEl, avatarValue.url);
            painted = true;
        }

        return painted;
    }

    function watchMiniProfile() {
        // Capture phase: the popup is opened by Steam's own handlers, and we
        // need to know who was hovered before it renders.
        document.addEventListener('mouseover', (e) => {
            const holder = e.target && e.target.closest && e.target.closest('[data-miniprofile]');
            if (holder) lastHoverMiniId = holder.getAttribute('data-miniprofile') || '';
        }, true);

        let timer = null;
        const observer = new MutationObserver(() => {
            if (peeking) return;
            // Cheap bail-out: this fires on every mutation on the page.
            const relevant = (slotState.miniProfile && slotState.miniProfile.active)
                || (slotState.avatarFrame && slotState.avatarFrame.active)
                || (slotState.avatar && slotState.avatar.active);
            if (!relevant) return;
            clearTimeout(timer);
            timer = setTimeout(paintMiniProfile, 30);
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    // ---------------- theme ----------------
    //
    // Steam does this two ways, and the slot handles both:
    //   free themes   -> a class on <body>, e.g. SummerTheme
    //   bought themes -> GameProfile_<appid>_<item>_Theme, whose colours come
    //                    from CSS variables (inline on shop previews, from a
    //                    stylesheet on real profiles)
    // Every profile page loads the same stylesheets, so a captured class
    // resolves anywhere; the variables are captured as computed values, which
    // covers both sources without caring which one it was.

    const THEME_VARS = [
        '--gradient-right', '--gradient-left', '--gradient-background',
        '--gradient-background-right', '--gradient-background-left',
        '--color-showcase-header', '--gradient-showcase-header-left',
        '--btn-background', '--btn-background-hover', '--btn-outline',
    ];

    const THEME_CLASS = /(^|\s)([A-Za-z0-9_]*Theme)(?=\s|$)/g;

    // Built-in themes are a plain class whose colours live in Steam's own
    // stylesheet: Summer, Midnight, Steel, Cosmic, Dark Mode, Purple and
    // whatever they add next. No game behind them — the name is the identity,
    // so derive it from the class rather than keeping a list that goes stale.
    const BUILTIN_THEMES = {
        DefaultTheme: 'Default',
        DarkModeTheme: 'Dark Mode',
    };

    // A "Special Profile" — the bundles that override any theme setting —
    // renders with the generic GameProfileTheme class, transparent gradients,
    // and neutral button tints, with no appid anywhere in the page. It is a
    // real theme even though every gradient is transparent, so a blank-gradient
    // test alone would wrongly call it "no theme".
    const SPECIAL_PROFILE_MARKERS = {
        '--btn-background': /rgba\(0,\s*0,\s*0,\s*\.?2\)/,
        '--btn-background-hover': /rgba?\(255,\s*255,\s*255,\s*\.?1\)/,
        '--btn-outline': /rgba?\(255,\s*255,\s*255,\s*\.?1\)/,
    };

    function looksLikeSpecialProfile(vars) {
        if (!vars) return false;
        for (const name of Object.keys(SPECIAL_PROFILE_MARKERS)) {
            const value = vars[name];
            if (!value || !SPECIAL_PROFILE_MARKERS[name].test(value.replace(/\s+/g, ' '))) return false;
        }
        return true;
    }

    function themeClassesOf(el) {
        const found = [];
        let match;
        THEME_CLASS.lastIndex = 0;
        while ((match = THEME_CLASS.exec(' ' + el.className + ' ')) !== null) {
            found.push(match[2]);
        }
        return found;
    }

    // The appid is right there in the class, and Steam's capsule art sits at a
    // predictable public URL — so a theme can have a real thumbnail and a real
    // name instead of a number.
    let appNames = {};

    function themeAppId(value) {
        if (value && value.appid) return value.appid;
        const match = /^GameProfile_(\d+)_/.exec((value && value.bodyClass) || '');
        return match ? match[1] : '';
    }

    // No guessing the appid from other equipped items: someone can wear a
    // background from one game and a theme from another, and naming the wrong
    // game sends people hunting for an item that isn't there. It also attached
    // bogus game names to free Steam themes, which have no appid at all.

    // Preview pages carry ?appid= even when <body> only has the generic class.
    function appIdFromUrl() {
        try {
            const value = new URLSearchParams(location.search).get('appid');
            return /^\d+$/.test(value || '') ? value : '';
        } catch (e) {
            return '';
        }
    }

    function capsuleUrls(appid) {
        return [
            'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/' + appid + '/capsule_231x87.jpg',
            'https://cdn.cloudflare.steamstatic.com/steam/apps/' + appid + '/capsule_231x87.jpg',
        ];
    }

    async function resolveAppName(appid) {
        if (!appid) return '';
        if (appNames[appid] !== undefined) return appNames[appid];
        const data = await requestJson(
            'https://store.steampowered.com/api/appdetails?appids=' + appid + '&filters=basic');
        const entry = data && data[appid];
        const name = (entry && entry.success && entry.data && entry.data.name) || '';
        appNames[appid] = name;   // cache misses too, so we ask once
        await store.set(APP_NAMES_KEY, JSON.stringify(appNames));
        return name;
    }

    function themeLabel(value) {
        if (!value) return '';
        const appid = themeAppId(value);
        if (appid && appNames[appid]) return appNames[appid];
        return value.label || prettyThemeName(value.bodyClass);
    }

    function prettyThemeName(bodyClass, appid, vars) {
        if (!bodyClass) return 'Theme';
        if (BUILTIN_THEMES[bodyClass]) return BUILTIN_THEMES[bodyClass];
        const game = /^GameProfile_(\d+)_(\d+)_Theme$/.exec(bodyClass);
        if (game) return 'Game theme ' + game[1] + '/' + game[2];
        if (bodyClass === 'GameProfileTheme') {
            if (appid) return 'Game theme ' + appid;
            // Steam doesn't put the game anywhere in the page for these.
            return looksLikeSpecialProfile(vars) ? 'Special Profile theme' : 'Game theme';
        }
        // PurpleTheme -> Purple, DarkModeTheme -> Dark Mode
        return bodyClass.replace(/Theme$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
        return bodyClass.replace(/Theme$/, '') || bodyClass;
    }

    const themeSlot = {
        id: 'theme',
        label: 'Theme',
        kinds: ['theme'],

        find() { return document.body; },

        snapshot() {
            const body = document.body;
            if (!body) return { value: null, meta: {} };
            const classes = themeClassesOf(body);
            const computed = window.getComputedStyle(body);
            const vars = {};
            for (const name of THEME_VARS) {
                const value = computed.getPropertyValue(name).trim();
                if (value) vars[name] = value;
            }
            if (!classes.length && !Object.keys(vars).length) return { value: null, meta: {} };

            // Pages carry both the generic GameProfileTheme and the specific
            // GameProfile_<appid>_<item>_Theme. Taking the first one found lost
            // the appid — and with it the capsule art and the game's name.
            const specific = classes.find(cls => /^GameProfile_\d+_\d+_Theme$/.test(cls));
            const named = classes.find(cls => cls !== 'GameProfileTheme');
            const bodyClass = specific || named || classes[0] || '';

            // No "all transparent means no theme" shortcut: a real theme can
            // be transparent at the top of the page and coloured further down.
            const fromClass = /^GameProfile_(\d+)_/.exec(bodyClass);
            const appid = fromClass ? fromClass[1] : appIdFromUrl();

            return {
                value: {
                    kind: 'theme', bodyClass, appid, vars,
                    label: prettyThemeName(bodyClass, appid, vars),
                },
                meta: {},
            };
        },

        apply(state, value) {
            const body = document.body;
            if (!body) return { ok: false, message: 'The page hasn\u2019t finished loading. Wait a moment and try again.' };

            if (!state.original) {
                const inline = {};
                for (const name of THEME_VARS) inline[name] = body.style.getPropertyValue(name);
                state.original = { className: body.className, inline };
            }

            for (const cls of themeClassesOf(body)) body.classList.remove(cls);
            if (value.bodyClass) body.classList.add(value.bodyClass);
            // Shop previews use the generic class with inline variables; adding
            // it makes those variables apply on a normal profile page too.
            if (Object.keys(value.vars || {}).length) body.classList.add('GameProfileTheme');

            for (const name of THEME_VARS) {
                const next = (value.vars || {})[name];
                if (next) body.style.setProperty(name, next);
                else body.style.removeProperty(name);
            }

            state.targetEl = body;
            return { ok: true };
        },

        verify(state, value) {
            const body = document.body;
            if (!body) return false;
            if (value.bodyClass && !body.classList.contains(value.bodyClass)) return false;
            for (const name of Object.keys(value.vars || {})) {
                if (body.style.getPropertyValue(name) !== value.vars[name]) return false;
            }
            return true;
        },

        restore(state) {
            const body = document.body;
            if (!body || !state.original) return;
            body.className = state.original.className;
            for (const name of THEME_VARS) {
                const previous = state.original.inline[name];
                if (previous) body.style.setProperty(name, previous);
                else body.style.removeProperty(name);
            }
        },

        peekOut(state) {
            this.restore(state);
            return { swapped: true };
        },

        peekIn(state) {
            if (state.active) this.apply(state, state.active);
        },
    };

    const SLOTS = [backgroundSlot, avatarFrameSlot, avatarSlot, miniProfileSlot, themeSlot];
    const SLOT_BY_ID = {};
    for (const slot of SLOTS) SLOT_BY_ID[slot.id] = slot;

    // =================================================================
    // Engine
    // =================================================================

    const slotState = {};
    for (const slot of SLOTS) {
        slotState[slot.id] = { original: null, targetEl: null, active: null, neutralized: [], peek: null, created: false, targets: null };
    }

    let pageSnapshot = {};      // slotId -> { value, meta }
    let snapshotTaken = false;
    let peeking = false;
    let peekLatched = false;    // O toggled it on; releasing P or the button doesn't end it
    let onPeekChange = null;    // set by the panel, to show the latch on the Peek button
    let autoReapply = true;
    let numberKeys = true;
    let confirmDelete = false;
    let failedReapplies = 0;
    let statusEl = null;

    function setStatus(message, isError) {
        if (message) console.log('[previewer]', message);
        clearTimeout(statusFadeTimer);
        clearTimeout(statusSwapTimer);
        if (!statusEl) return;
        showStatusText(message || standingNote(), message ? !!isError : !!standingNotes.lost);
        // Results fade: the page shows what happened, and a stale line reads
        // as if it were still news. Errors stay until the next message, so a
        // failure is still explained after a glance away (fail loudly).
        if (!message || isError) return;
        const shownFor = Math.min(8000, 3000 + message.length * 40);
        statusFadeTimer = setTimeout(() => {
            statusEl.classList.add('pp-fading');
            statusSwapTimer = setTimeout(() => showStatusText(standingNote(), !!standingNotes.lost), 600);
        }, shownFor);
    }

    // Standing notes describe a state that's still true and that nothing
    // else on screen explains, like "press O to go back" while the page's
    // own look is showing. They stay up for as long as the state lasts, and
    // a fading result falls back to them rather than to an empty line.
    // First non-empty one wins; `lost` (this tab needs a reload) shows red.
    const standingNotes = { lost: '', peek: '', mode: '' };
    let statusFadeTimer = null;
    let statusSwapTimer = null;

    function standingNote() {
        return standingNotes.lost || standingNotes.peek || standingNotes.mode;
    }

    function showStatusText(text, isError) {
        statusEl.classList.remove('pp-fading');
        statusEl.textContent = text;
        statusEl.classList.toggle('pp-error', isError);
    }

    // Sets or clears a standing note. It shows straight away, replacing
    // whatever result was on screen.
    function setStandingNote(key, text) {
        if (standingNotes[key] === (text || '')) return;
        standingNotes[key] = text || '';
        if (text) console.log('[previewer]', text);
        setStatus('', false);
    }

    // ---------------- whose profile is this ----------------
    //
    // Apply paints over the owner's look, which only makes sense on your own
    // profile; anywhere else the panel is grab-only. Measured against
    // fixtures/clean/ (three own pages, two other people's): all three
    // strategies agree on every one. The script is sandboxed, so page globals
    // are read out of the inline script text rather than off window.

    function inlineScriptText() {
        return Array.from(document.querySelectorAll('script:not([src])'))
            .map(s => s.textContent).join('\n');
    }

    function viewerInfo() {
        const config = document.getElementById('application_config');
        let info = {};
        try { info = JSON.parse((config && config.getAttribute('data-userinfo')) || '{}') || {}; }
        catch (e) { info = {}; }
        if (!info.steamid) {
            const m = /\bg_steamID\s*=\s*"(\d+)"/.exec(inlineScriptText());
            if (m) info.steamid = m[1];
        }
        return info;
    }

    const OWNERSHIP_STRATEGIES = [
        {
            // Steam's own answer, emitted beside g_rgProfileData.
            name: 'g_bViewingOwnProfile',
            test() {
                const m = /\bg_bViewingOwnProfile\s*=\s*(\w+)/.exec(inlineScriptText());
                return m ? (m[1] === '1' || m[1] === 'true') : null;
            },
        },
        {
            name: 'viewer steamid vs g_rgProfileData.steamid',
            test() {
                const viewer = viewerInfo().steamid;
                const m = /\bg_rgProfileData\s*=\s*\{[^;]*?"steamid"\s*:\s*"(\d+)"/.exec(inlineScriptText());
                return (viewer && m) ? String(viewer) === m[1] : null;
            },
        },
        {
            name: 'viewer accountid vs header avatar data-miniprofile',
            test() {
                const viewer = viewerInfo().accountid;
                const owner = document.querySelector('.playerAvatar.profile_header_size[data-miniprofile]');
                return (viewer && owner) ? String(viewer) === owner.getAttribute('data-miniprofile') : null;
            },
        },
    ];

    let ownership = { owns: null, via: '' };
    let applyEverywhere = false;

    function detectOwnership() {
        if (ownership.owns !== null) return ownership;
        for (const strategy of OWNERSHIP_STRATEGIES) {
            let owns = null;
            try { owns = strategy.test(); } catch (e) { /* try the next one */ }
            if (owns === null) continue;
            ownership = { owns, via: strategy.name };
            console.log('[previewer] own profile: ' + owns + ' (via ' + strategy.name + ')');
            return ownership;
        }
        return ownership;
    }

    // Boot can fire before the markers have parsed in (on a preview page the
    // outer .no_header comes first), so an undecided page gets until
    // DOMContentLoaded before giving up.
    async function resolveOwnership() {
        if (detectOwnership().owns === null && document.readyState === 'loading') {
            await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
            detectOwnership();
        }
        if (ownership.owns === null) console.warn('[previewer] could not tell whose profile this is \u2014 allowing Apply');
        return ownership;
    }

    // Steam's own item preview (?previewprofile=1) is there to show one item
    // on your profile; painting the try-on over it hides the very thing
    // being inspected. Grab-only, even though it's your profile.
    function onSteamPreview() {
        return new URLSearchParams(location.search).get('previewprofile') === '1';
    }

    // Undecided means detection broke, not that the page is someone else's:
    // fail open, so a Steam rename can't lock people out of their own profile.
    function applyHere() {
        if (ON_STORE) return false;
        if (applyEverywhere) return true;
        return !onSteamPreview() && ownership.owns !== false;
    }

    function snapshotPage() {
        if (snapshotTaken) return;
        const owner = document.querySelector('.playerAvatar.profile_header_size[data-miniprofile]')
            || document.querySelector('[data-miniprofile]');
        ownerMiniId = owner ? (owner.getAttribute('data-miniprofile') || '') : '';
        pageSnapshot = {};
        for (const slot of SLOTS) {
            try { pageSnapshot[slot.id] = slot.snapshot(); }
            catch (e) {
                console.warn('[previewer] snapshot failed for', slot.id, e);
                pageSnapshot[slot.id] = { value: null, meta: {} };
            }
        }
        snapshotTaken = true;
        console.log('[previewer] page snapshot:', pageSnapshot);
    }

    // Volatile slots (anything built on demand, like the mini profile popup)
    // have nothing to snapshot at page load, so re-read them when asked.
    // Skipped once the slot is applied, or we'd capture our own paint back.
    async function refreshVolatileSnapshot(slotId) {
        const slot = SLOT_BY_ID[slotId];
        if (!slot || !slot.volatile) return;
        if (slotState[slotId].active) return;

        let fetched = null;
        if (slot.ensure) {
            try { fetched = await slot.ensure(); }
            catch (e) { console.warn('[previewer] ensure failed for', slotId, e); }
        }
        try {
            const snap = slot.snapshot();
            if (snap && snap.value) { pageSnapshot[slotId] = snap; return; }
        } catch (e) {
            console.warn('[previewer] volatile snapshot failed for', slotId, e);
        }
        if (fetched) pageSnapshot[slotId] = { value: fetched, meta: {} };
    }

    function anyActive() {
        return SLOTS.some(slot => slotState[slot.id].active);
    }

    function activeSet() {
        const out = {};
        for (const slot of SLOTS) {
            const value = slotState[slot.id].active;
            if (value) out[slot.id] = value;
        }
        return out;
    }

    function applySlot(slotId, rawValue) {
        const slot = SLOT_BY_ID[slotId];
        if (!slot) return false;
        // A latched peek can sit there while you click a preset. Painting
        // under it would leave peekIn holding memos of a look that's gone.
        if (peeking) peekEnd();
        const value = normalizeValue(rawValue);
        if (!value) { setStatus('Nothing to apply for ' + slot.label + '.', true); return false; }

        const problem = validateValue(value);
        if (problem) { setStatus(slot.label + ': ' + problem, true); return false; }

        const state = slotState[slotId];
        const meta = (pageSnapshot[slotId] && pageSnapshot[slotId].meta) || {};

        // Async outcomes (media events, load probes) report back here. Only
        // failures reach the status line: this also runs on page load,
        // auto-reapply and cross-tab sync, where a success message describes
        // nothing the user did, and a late one ("video playing") overwrote
        // the message about what they did. Success is the caller's to say.
        const report = (result) => {
            if (result.reapply) { applySlot(slotId, result.reapply); return; }
            if (!result.ok) setStatus(result.message, true);
        };

        let result;
        try { result = slot.apply(state, value, meta, report); }
        catch (e) {
            console.warn('[previewer] apply failed for', slotId, e);
            setStatus(slot.label + ' couldn\u2019t be applied. Reload the page and try again.', true);
            return false;
        }

        if (!result || !result.ok) {
            setStatus(slot.label + ': ' + ((result && result.message) || 'could not apply.'), true);
            return false;
        }
        state.active = value;
        return true;
    }

    function clearSlot(slotId, quiet) {
        const slot = SLOT_BY_ID[slotId];
        const state = slotState[slotId];
        if (!slot) return;
        if (peeking) peekEnd();
        try { slot.restore(state); }
        catch (e) { console.warn('[previewer] restore failed for', slotId, e); }
        state.original = null;
        state.targetEl = null;
        state.active = null;
        state.created = false;
        state.targets = null;
        if (!quiet) setStatus(slot.label + ' cleared.', false);
    }

    function clearAll(quiet) {
        for (const slot of SLOTS) clearSlot(slot.id, true);
        if (!quiet) setStatus('Cleared.', false);
    }

    function peekStart() {
        if (peeking || !anyActive()) return;
        peeking = true;
        for (const slot of SLOTS) {
            const state = slotState[slot.id];
            if (!state.active) continue;
            try { state.peek = slot.peekOut(state); }
            catch (e) { console.warn('[previewer] peekOut failed for', slot.id, e); }
        }
        // No message: while P is held, the page itself is the feedback.
    }

    function peekEnd() {
        if (!peeking) return;
        for (const slot of SLOTS) {
            const state = slotState[slot.id];
            if (!state.peek) continue;
            try { slot.peekIn(state, state.peek); }
            catch (e) { console.warn('[previewer] peekIn failed for', slot.id, e); }
            state.peek = null;
        }
        peeking = false;
        const wasLatched = peekLatched;
        peekLatched = false;
        if (onPeekChange) onPeekChange();
        // Take down "press O to go back" once it no longer applies.
        if (wasLatched) setStandingNote('peek', '');
    }

    // What releasing P or the Peek button does: a held peek ends, a latched
    // one stays until O is pressed again.
    function peekRelease() {
        if (!peekLatched) peekEnd();
    }

    // O: flip between the try-on and the page's own look, and stay there.
    function peekToggle() {
        if (peeking) { peekEnd(); return; }
        if (!anyActive()) {
            if (applyHere()) setStatus('Nothing applied yet, so there\u2019s nothing to peek past.', true);
            return;
        }
        peekStart();
        if (!peeking) return;
        peekLatched = true;
        if (onPeekChange) onPeekChange();
        // The one message that stays: the try-on just vanished, maybe from
        // a stray key press, and nothing else says how to get it back.
        setStandingNote('peek', 'Showing this page\u2019s own look \u2014 press O to go back.');
    }

    function allStillApplied() {
        for (const slot of SLOTS) {
            const state = slotState[slot.id];
            if (!state.active) continue;
            let ok = false;
            try { ok = slot.verify(state, state.active); } catch (e) { ok = false; }
            if (!ok) return false;
        }
        return true;
    }

    function reapplyActive(reason) {
        if (!autoReapply || peeking || !anyActive() || !applyHere()) return;
        console.log('[previewer] re-applying:', reason);
        for (const slot of SLOTS) {
            const value = slotState[slot.id].active;
            if (value) applySlot(slot.id, value);
        }
    }

    function isTypingTarget(el) {
        if (!el) return false;
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    }

    // ---------------- watchers ----------------

    let clobberTimer = null;

    function watchForClobber() {
        const observer = new MutationObserver(() => {
            if (!autoReapply || peeking || !anyActive()) return;
            clearTimeout(clobberTimer);
            clobberTimer = setTimeout(() => {
                if (peeking || allStillApplied()) { failedReapplies = 0; return; }
                if (failedReapplies >= 3) {
                    if (autoReapply) {
                        autoReapply = false;
                        setStatus('Steam keeps undoing the try-on on this page, so re-applying it is paused' +
                            ' until you reload. Apply still works.', true);
                    }
                    return;
                }
                failedReapplies++;
                reapplyActive('page reset something');
            }, 300);
        });
        observer.observe(document.body, {
            childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'src', 'srcset'],
        });
    }

    function handleUrlChange() {
        for (const slot of SLOTS) {
            const state = slotState[slot.id];
            restoreAncestors(state.neutralized);
            if (slot.removeInjected) slot.removeInjected();
            state.original = null;
            state.targetEl = null;
            state.peek = null;
            state.created = false;
            state.targets = null;
        }
        peeking = false;
        peekLatched = false;
        if (onPeekChange) onPeekChange();
        snapshotTaken = false;
        failedReapplies = 0;
        ownership = { owns: null, via: '' };
        setTimeout(() => {
            snapshotPage();
            detectOwnership();
            reapplyActive('navigation');
            if (onApplyModeChange) onApplyModeChange();
        }, 300);
    }

    // Set by the panel, so a navigation can relabel it for the new page.
    let onApplyModeChange = null;

    function watchForNavigation() {
        let lastUrl = location.href;
        // Polling rather than patching history.pushState: the userscript
        // sandbox and the page see different window objects.
        setInterval(() => {
            if (location.href === lastUrl) return;
            lastUrl = location.href;
            handleUrlChange();
        }, 1000);
        window.addEventListener('popstate', handleUrlChange);
    }

    // =================================================================
    // Panel
    // =================================================================

    // ---------------- points shop capture ----------------
    //
    // The Points Shop previews items in an in-page modal rather than opening
    // a profile, and it lives on store.steampowered.com. There's no profile
    // there to modify, so that page is capture-only: grab the previewed item
    // into a slot, save it as a preset, and it's waiting on any profile page.
    // Storage is per-script rather than per-origin, so both domains share it.

    const ON_STORE = location.hostname === 'store.steampowered.com';

    // Order matters: the first match wins when a label is genuinely ambiguous
    // ("Mini-Profile Background" contains "Profile Background").
    const STORE_TYPE_PATTERNS = [
        { slot: 'miniProfile', test: /mini[-\s]?profile/i },
        { slot: 'avatarFrame', test: /avatar frame/i },
        // "avatar" but not "avatar frame", so a frame can't match both.
        { slot: 'avatar', test: /animated avatar|\bavatar\b(?!\s*frame)/i },
        { slot: 'background', test: /profile background/i },
    ];

    // Language-independent typing. Amid the hashed class names Steam keeps a
    // few semantic ones, and they differ per item type:
    //   mini profile -> a .miniprofile_* element in the preview
    //   avatar       -> the previewed image itself carries .avatar
    //   avatar frame -> an img.avatar is on show, but the item is another image
    //   background   -> no avatar anywhere; a video or a CSS background-image
    // This also works for items the user already owns, since it never reads
    // the purchase text.
    function detectSlotStructural(root, mediaEl) {
        if (!root || !mediaEl) return '';
        if (pageOne(root, '[class*="miniprofile"]')) return 'miniProfile';
        if (mediaEl.classList && mediaEl.classList.contains('avatar')) return 'avatar';
        if (pageOne(root, 'img.avatar')) {
            return mediaEl.tagName === 'IMG' ? 'avatarFrame' : '';
        }
        return 'background';
    }

    function withArticle(text) {
        return (/^[aeiou]/i.test(text || '') ? 'an ' : 'a ') + text;
    }

    function slotFromLabel(label) {
        for (const entry of STORE_TYPE_PATTERNS) {
            if (entry.test.test(label)) return entry.slot;
        }
        return '';
    }

    // Every shop modal states the type exactly once, in a fixed sentence:
    // "Use your Steam Points to get this Mini Profile Background." Matching
    // just that phrase beats scanning the whole modal, where an avatar's
    // description mentioning "mini profile" was enough to misfile it — and the
    // avatar's own ancestors carry no text at all to narrow it down.
    function detectSlotFromContext(mediaEl, fallbackRoot) {
        const blob = (fallbackRoot ? pageText(fallbackRoot) : '').replace(/\s+/g, ' ');
        const stated = /get this ([^.]{2,60})\./i.exec(blob);
        if (stated) {
            const slot = slotFromLabel(stated[1]);
            if (slot) return slot;
        }

        // Tiles have no such sentence: fall back to widening out from the
        // media until exactly one type matches.
        let node = mediaEl;
        for (let depth = 0; node && depth < 5; depth++) {
            const text = pageText(node);
            const hits = STORE_TYPE_PATTERNS.filter(entry => entry.test.test(text));
            if (hits.length === 1) return hits[0].slot;
            node = node.parentElement;
        }
        return slotFromLabel(blob);
    }

    function storeModal() {
        return document.querySelector('.FullModalOverlay dialog[open]')
            || document.querySelector('dialog[open]')
            || document.querySelector('.FullModalOverlay .ModalOverlayContent.active')
            || null;
    }

    // The panel docks inside Steam's dialog (see dockPanel), so every read of
    // the dialog has to look past it. A plain querySelector found the panel's
    // own .pp-title and reported the item as "Try-On for Steam Profiles".
    function pageAll(root, selector) {
        return Array.from(root.querySelectorAll(selector)).filter(el => !el.closest('#pp-panel'));
    }

    function pageOne(root, selector) {
        return pageAll(root, selector)[0] || null;
    }

    // The panel is one subtree, so its text sits in one piece inside the
    // dialog's text and can be cut out whole.
    function pageText(root) {
        const text = (root && root.textContent) || '';
        const own = root && root.querySelector ? root.querySelector('#pp-panel') : null;
        return own ? text.replace(own.textContent, ' ') : text;
    }

    const ITEM_ASSET = /\/community_assets\/images\/items\/(\d+)\//;
    // Steam sometimes emits a <source> whose src ends in ".../undefined" next
    // to the real one. Real assets always end in a file extension.
    const ITEM_FILE = /\/[^\/?#]+\.[a-z0-9]{2,5}(?:[?#]|$)/i;
    const isItemAsset = url => !!url && ITEM_ASSET.test(url) && ITEM_FILE.test(url);

    // Pulls an item out of any container: a shop tile or a preview modal.
    // Videos before images, because a video item's poster is also an image.
    function previewFromContainer(root, scope) {
        if (!root || !root.querySelectorAll) return null;
        const inScope = url => isItemAsset(url) && (!scope || scope.test(url));
        const areaOf = (el) => {
            const rect = el.getBoundingClientRect();
            return rect.width * rect.height;
        };

        // Collect everything, then take the biggest. Taking the first in
        // document order could pick the user's own equipped frame instead of
        // the item being previewed; the preview is always the largest thing.
        const candidates = [];

        for (const video of pageAll(root, 'video')) {
            const clip = { kind: 'video', mp4: '', webm: '', poster: '' };
            const poster = video.getAttribute('poster') || '';
            if (inScope(poster)) clip.poster = poster;
            for (const source of video.querySelectorAll('source')) {
                const src = source.getAttribute('src') || '';
                if (!inScope(src)) continue;
                const type = source.getAttribute('type') || '';
                if (/\.webm/i.test(src) || type.includes('webm')) clip.webm = clip.webm || src;
                else if (/\.mp4/i.test(src) || type.includes('mp4')) clip.mp4 = clip.mp4 || src;
            }
            if (clip.mp4 || clip.webm) candidates.push({ value: clip, el: video, area: areaOf(video) });
            else if (clip.poster) {
                candidates.push({ value: { kind: 'image', url: clip.poster }, el: video, area: areaOf(video) });
            }
        }

        for (const img of pageAll(root, 'img')) {
            const src = img.getAttribute('src') || '';
            if (!inScope(src)) continue;
            candidates.push({ value: { kind: 'image', url: src }, el: img, area: areaOf(img) });
        }

        // Static backgrounds aren't an <img> at all — they're painted as a CSS
        // background-image on a div.
        for (const el of pageAll(root, '[style*="background-image"]')) {
            const url = urlFromCssValue(el.getAttribute('style') || '');
            if (!inScope(url)) continue;
            const value = { kind: 'image', url };
            const tile = tileStyleOf(el);
            if (tile) value.tile = tile;
            candidates.push({ value, el, area: areaOf(el) });
        }

        if (!candidates.length) return null;
        candidates.sort((a, b) => b.area - a.area);
        const best = candidates[0];

        return {
            slotId: detectSlotStructural(root, best.el) || detectSlotFromContext(best.el, root),
            value: best.value,
            title: '',
            mediaEl: best.el,
        };
    }

    function firstSrcset(el) {
        if (!el) return '';
        const img = el.tagName === 'IMG' ? el : el.querySelector('img');
        if (img) {
            const src = img.getAttribute('src');
            if (src) return src;
            const set = img.getAttribute('srcset');
            if (set) return set.split(',')[0].trim().split(/\s+/)[0];
        }
        const source = el.querySelector && el.querySelector('source[srcset]');
        return source ? source.getAttribute('srcset').split(',')[0].trim().split(/\s+/)[0] : '';
    }

    // The store dialog embeds the real preview in a cross-origin <iframe>, so
    // the page itself can't be read from here — everything scrapeable in the
    // dialog is the little item list beside it, whose background thumbnail is
    // a ?size=320x200 crop. Fetching the iframe's URL gives the genuine page:
    // full-size assets and, unlike the dialog, the theme.
    function parsePreviewDocument(doc) {
        const slots = {};

        const header = Array.from(doc.querySelectorAll('.no_header'))
            .find(el => !el.querySelector('.no_header') && el.querySelector('.profile_header_bg'))
            || doc.querySelector('.profile_page.has_profile_background');

        const video = doc.querySelector('.profile_animated_background video');
        if (video) {
            const clip = { kind: 'video', mp4: '', webm: '', poster: video.getAttribute('poster') || '' };
            for (const source of video.querySelectorAll('source')) {
                const src = source.getAttribute('src') || '';
                const type = source.getAttribute('type') || '';
                if (/\.webm/i.test(src) || type.includes('webm')) clip.webm = clip.webm || src;
                else if (/\.mp4/i.test(src) || type.includes('mp4')) clip.mp4 = clip.mp4 || src;
            }
            if (clip.mp4 || clip.webm) slots.background = clip;
        }
        if (!slots.background && header) {
            const url = urlFromCssValue(header.getAttribute('style') || '');
            if (url) slots.background = { kind: 'image', url };
        }

        const frameUrl = firstSrcset(doc.querySelector('.profile_avatar_frame'));
        if (frameUrl) slots.avatarFrame = { kind: 'image', url: frameUrl };

        const avatarHolder = doc.querySelector('.playerAvatarAutoSizeInner > picture')
            || doc.querySelector('.playerAvatarAutoSizeInner > img');
        const avatarUrl = firstSrcset(avatarHolder);
        if (avatarUrl) slots.avatar = { kind: 'image', url: avatarUrl };

        // Themes ship as an inline rule on these pages, so read it as text
        // rather than via computed styles, which a parsed document has none of.
        const body = doc.body;
        const classes = body ? themeClassesOf(body) : [];
        const vars = {};
        for (const style of doc.querySelectorAll('style')) {
            const text = style.textContent || '';
            if (!/body\.[A-Za-z0-9_]*Theme/.test(text)) continue;
            for (const match of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
                if (THEME_VARS.indexOf(match[1]) !== -1) vars[match[1]] = match[2].trim();
            }
        }
        if (classes.length || Object.keys(vars).length) {
            const specific = classes.find(cls => /^GameProfile_\d+_\d+_Theme$/.test(cls));
            const named = classes.find(cls => cls !== 'GameProfileTheme');
            const bodyClass = specific || named || classes[0] || 'GameProfileTheme';
            const fromClass = /^GameProfile_(\d+)_/.exec(bodyClass);
            const appid = fromClass ? fromClass[1] : '';
            slots.theme = {
                kind: 'theme', bodyClass, appid, vars,
                label: prettyThemeName(bodyClass, appid, vars),
            };
        }

        return slots;
    }

    function assetKey(url) {
        return (url || '').split('?')[0].split('/').pop();
    }

    // The mini profile isn't rendered on a profile page, so it comes from the
    // dialog's item list. Which entry it is gets settled by elimination against
    // the assets the preview page already gave us — no English labels involved.
    function miniFromBundleList(modal, known) {
        const seen = new Set();
        for (const value of Object.values(known)) {
            if (!value) continue;
            if (value.kind === 'image') seen.add(assetKey(value.url));
            else if (value.kind === 'video') {
                for (const key of ['mp4', 'webm', 'poster']) if (value[key]) seen.add(assetKey(value[key]));
            }
        }

        const entries = [];
        for (const img of pageAll(modal, 'img')) {
            const src = img.getAttribute('src') || '';
            if (!ITEM_ASSET.test(src)) continue;
            entries.push(src.split('?')[0]);
        }
        // First entry is the bundle's own cover art, not a wearable item.
        const candidates = entries.slice(1).filter(url => !seen.has(assetKey(url)));
        return candidates.length ? { kind: 'image', url: candidates[0] } : null;
    }

    // The fetched page only identifies the theme by its generic class, but the
    // dialog shows the bundle's real name beside the cover art — "Beach Boil",
    // "Summer Sale 2026". Read it from there instead of settling for
    // "Special Profile theme". It's a proper noun, so no language issue.
    function bundleTitle(modal) {
        for (const img of pageAll(modal, 'img')) {
            const src = img.getAttribute('src') || '';
            if (!ITEM_ASSET.test(src)) continue;
            let node = img.parentElement;
            for (let depth = 0; node && depth < 3; depth++) {
                const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
                if (text) return text.split(/\s{2,}|(?=[A-Z][a-z]+ Profile$)/)[0].slice(0, 60);
                node = node.parentElement;
            }
            break;   // only the first entry, which is the bundle's own cover
        }
        return '';
    }

    // Bundle titles often end in "... Profile", which adds nothing once the
    // value is already sitting in a row labelled Theme.
    function trimThemeTitle(title) {
        return (title || '').replace(/\s*\bProfile\s*$/i, '').trim();
    }

    // The first item asset in the dialog is the bundle's own cover art — a
    // better thumbnail for a Special Profile than a flat colour swatch.
    function bundleCover(modal) {
        for (const img of pageAll(modal, 'img')) {
            const src = img.getAttribute('src') || '';
            if (ITEM_ASSET.test(src)) return src.split('?')[0];
        }
        return '';
    }

    function previewFrameUrl(modal) {
        const frame = modal && pageOne(modal, 'iframe[src*="previewprofile=1"]');
        const url = frame ? frame.getAttribute('src') : '';
        return url ? url.replace(/&amp;/g, '&') : '';
    }

    // Preview pages by URL, holding the request itself: a Grab pressed while
    // the page is still downloading waits for that download rather than
    // starting another. A failed one is dropped so the next Grab retries,
    // but prefetching skips it, or the 250ms poll would retry it nonstop.
    const bundlePages = new Map();
    const bundleFailed = new Set();
    const BUNDLE_PAGES_MAX = 10;

    function bundlePage(url) {
        let page = bundlePages.get(url);
        if (!page) {
            page = requestText(url).then((html) => {
                if (html) bundleFailed.delete(url);
                else {
                    bundleFailed.add(url);
                    if (bundlePages.get(url) === page) bundlePages.delete(url);
                }
                return html;
            });
            bundlePages.set(url, page);
            if (bundlePages.size > BUNDLE_PAGES_MAX) bundlePages.delete(bundlePages.keys().next().value);
        }
        return page;
    }

    // Steam takes ~0.5s to build a preview page (measured; the extension's
    // own overhead is ~50ms at most), and people look at a bundle before
    // grabbing it. So the download starts as soon as the dialog opens.
    function prefetchBundle() {
        const url = previewFrameUrl(storeModal());
        if (url && !bundleFailed.has(url)) bundlePage(url);
    }

    async function bundleFromPreviewFrame(modal) {
        const url = previewFrameUrl(modal);
        if (!url) return null;

        // Parsed fresh each time (~4ms): the dialog-derived parts below are
        // added to the result, so a shared parsed copy would collect them.
        const html = await bundlePage(url);
        if (!html) return null;

        const doc = new DOMParser().parseFromString(html, 'text/html');
        const slots = parsePreviewDocument(doc);
        const mini = miniFromBundleList(modal, slots);
        if (mini) slots.miniProfile = mini;

        const title = trimThemeTitle(bundleTitle(modal));
        if (slots.theme) {
            if (title) slots.theme.label = title;
            const cover = bundleCover(modal);
            if (cover) slots.theme.thumb = cover;
        }

        if (!Object.keys(slots).length) return null;
        return slots;
    }

    // A "Game Profile" bundle previews every piece at once — background,
    // avatar, frame, mini profile and theme. Taking only the largest asset
    // grabbed whichever image happened to be biggest and filed it as a
    // background. This pulls each piece out and assigns it by structure.
    function bundleFromContainer(root, scope) {
        if (!root || !root.querySelectorAll) return null;
        const inScope = url => isItemAsset(url) && (!scope || scope.test(url));
        const found = {};

        const claim = (slotId, value, el) => {
            if (!slotId || found[slotId]) return;
            found[slotId] = { value, el, area: el ? el.getBoundingClientRect().width * el.getBoundingClientRect().height : 0 };
        };

        const classifyEl = (el) => {
            if (el.closest('[class*="miniprofile"]')) return 'miniProfile';
            if (el.closest('[class*="frame"]') || /frame/i.test(el.className || '')) return 'avatarFrame';
            if (el.closest('[class*="avatar"]') || /\bavatar\b/i.test(el.className || '')) return 'avatar';
            return '';
        };

        for (const video of pageAll(root, 'video')) {
            const clip = { kind: 'video', mp4: '', webm: '', poster: '' };
            const poster = video.getAttribute('poster') || '';
            if (inScope(poster)) clip.poster = poster;
            for (const source of video.querySelectorAll('source')) {
                const src = source.getAttribute('src') || '';
                if (!inScope(src)) continue;
                const type = source.getAttribute('type') || '';
                if (/\.webm/i.test(src) || type.includes('webm')) clip.webm = clip.webm || src;
                else if (/\.mp4/i.test(src) || type.includes('mp4')) clip.mp4 = clip.mp4 || src;
            }
            if (!clip.mp4 && !clip.webm) continue;
            claim(classifyEl(video) || 'background', clip, video);
        }

        for (const img of pageAll(root, 'img')) {
            const src = img.getAttribute('src') || '';
            if (!inScope(src)) continue;
            claim(classifyEl(img), { kind: 'image', url: src }, img);
        }

        // Static backgrounds are painted as CSS, not <img>.
        for (const el of pageAll(root, '[style*="background-image"]')) {
            const url = urlFromCssValue(el.getAttribute('style') || '');
            if (!inScope(url)) continue;
            claim(classifyEl(el) || 'background', { kind: 'image', url }, el);
        }

        // The bundle's colours, if the preview carries them.
        const themed = pageOne(root, '[style*="--gradient"], [class*="Theme"]');
        if (themed) {
            const computed = window.getComputedStyle(themed);
            const vars = {};
            for (const name of THEME_VARS) {
                const value = computed.getPropertyValue(name).trim();
                if (value) vars[name] = value;
            }
            if (Object.keys(vars).length) {
                const link = pageOne(root, 'a[href*="/points/shop/app/"]');
                const match = link ? (link.getAttribute('href') || '').match(/\/app\/(\d+)/) : null;
                const appid = match ? match[1] : '';
                found.theme = {
                    value: {
                        kind: 'theme', bodyClass: 'GameProfileTheme', appid, vars,
                        label: prettyThemeName('GameProfileTheme', appid, vars),
                    },
                    el: themed,
                };
            }
        }

        const slots = {};
        for (const id of Object.keys(found)) slots[id] = found[id].value;
        return Object.keys(slots).length >= 2 ? slots : null;
    }

    // Returns { slotId, value, title } describing whatever the modal shows.
    function storePreviewValue() {
        const modal = storeModal();
        if (!modal) return null;

        // The item's own assets sit under /items/<appid>/. Scoping to that
        // skips your own avatar frame and the app capsule in the same modal.
        const link = pageOne(modal, 'a[href*="/points/shop/app/"]');
        const appMatch = link ? (link.getAttribute('href') || '').match(/\/app\/(\d+)/) : null;
        const scope = appMatch ? new RegExp('/items/' + appMatch[1] + '/') : null;

        // Scope to the item's own appid first; if that finds nothing, retry
        // accepting any Steam item media in the modal.
        // A Game Profile bundle contains several items at once; grabbing it as
        // a single asset picked whichever image was largest and mislabelled it.
        // Bundles get no unscoped retry: every piece shares the bundle's appid,
        // and an unscoped pass counts the viewer's own equipped frame as a
        // second piece, turning any single item into a fake two-piece bundle.
        const bundle = bundleFromContainer(modal, scope);

        const found = previewFromContainer(modal, scope) || previewFromContainer(modal, null);
        if (!found) return bundle ? { slotId: '', value: null, title: '', bundle } : null;
        found.bundle = bundle;

        const titleNode = pageOne(modal, 'h1, h2, [class*="title"]');
        found.title = titleNode ? titleNode.textContent.trim().slice(0, 60) : '';
        return found;
    }

    // Clicking our panel counts as a click outside Steam's modal, so Steam
    // dismisses the preview before Grab can read it. Remember each preview as
    // it appears and read the remembered value instead of racing the DOM.
    let lastStorePreview = null;

    // Registered at document-start, so these run before Steam's own document
    // listeners. Capture: snapshot the preview before Steam can close it, so
    // the first Grab click works. Bubble: stopImmediatePropagation kills
    // Steam's dismiss listener on the same node — plain stopPropagation can't,
    // since it only stops OTHER nodes.
    //
    // mouseup and mousemove are deliberately not guarded: the panel drag ends
    // on document mouseup, and blocking it leaves the panel stuck to the cursor.
    function guardPanelClicks() {
        const inPanel = (e) => {
            const t = e.target;
            return !!(t && t.closest && t.closest('#pp-panel'));
        };
        for (const type of ['pointerdown', 'mousedown', 'click']) {
            document.addEventListener(type, (e) => {
                if (!inPanel(e)) return;
                const preview = storePreviewValue();
                if (preview) lastStorePreview = preview;
            }, true);
            document.addEventListener(type, (e) => {
                if (inPanel(e)) e.stopImmediatePropagation();
            }, false);
        }

        // Capture-phase blocking is the only thing that can beat Steam's
        // dismiss handler, but it also stops the event reaching our own
        // controls — that's what killed the buttons in 1.10 and stuck the
        // panel to the cursor in 1.11. So block exactly one event type that
        // nothing of ours listens for: buttons use click, dragging uses
        // mousedown. If Steam dismisses on pointerdown this keeps the preview
        // open; if it dismisses on something else, this costs nothing.
        document.addEventListener('pointerdown', (e) => {
            if (inPanel(e)) e.stopImmediatePropagation();
        }, true);
    }

    function watchStorePreviews() {
        let timer = null;
        const observer = new MutationObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const preview = storePreviewValue();
                if (preview) lastStorePreview = preview;
                prefetchBundle();
            }, 100);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        const initial = storePreviewValue();
        if (initial) lastStorePreview = initial;

        // The reliable one: just look, repeatedly. Whatever the preview is,
        // it's cached before you click anything, so Grab never has to race
        // Steam's close handler.
        setInterval(() => {
            const preview = storePreviewValue();
            if (preview) lastStorePreview = preview;
            prefetchBundle();
        }, 250);

        // Second capture point: the tile itself. Shop tiles
        // already carry the item's sources, poster and type label, so this
        // records the item before any modal exists — and survives Steam
        // closing that modal the moment our panel is clicked.
        document.addEventListener('pointerdown', (e) => {
            const target = e.target;
            if (!target || !target.closest || target.closest('#pp-panel')) return;
            // Walk outwards from the click: the first ancestor holding item
            // media is the tile, not the whole grid.
            let node = target;
            for (let depth = 0; node && node !== document.body && depth < 8; depth++) {
                const found = previewFromContainer(node, null);
                if (found) { lastStorePreview = found; return; }
                node = node.parentElement;
            }
        }, true);
    }

    function slotRowsMarkup() {
        return SLOTS.map(slot => {
            const kindToggle = slot.kinds.length > 1
                ? `<div style="margin-bottom:6px; font-size:11px;">` +
                  slot.kinds.map((kind, i) => `<label>
                      <input type="radio" name="ppKind_${slot.id}" value="${kind}"${i === 0 ? ' checked' : ''}>
                      ${kind === 'image' ? 'Image' : 'Video'}
                  </label>`).join('') + `</div>`
                : '';

            const fieldGroups = slot.kinds.map((kind, i) => {
                const inputs = KIND_FIELDS[kind].map(field =>
                    `<input data-slot="${slot.id}" data-kind="${kind}" data-field="${field.key}"
                        type="text" placeholder="${field.placeholder}">`
                ).join('');
                return `<div data-fields="${slot.id}" data-kind="${kind}"
                    style="display:${i === 0 ? '' : 'none'};">${inputs}</div>`;
            }).join('');

            // Kinds with no editable fields (the theme) show what's held instead.
            const info = slot.kinds.some(kind => !(KIND_FIELDS[kind] || []).length)
                ? `<div data-slotinfo="${slot.id}" class="pp-muted">
                       Nothing grabbed yet \u2014 press Grab on a page using the theme you want.
                   </div>`
                : '';

            return `
            <div data-slotrow="${slot.id}" class="pp-slot">
                <div data-slothead="${slot.id}" class="pp-slothead" title="Click to show this slot's URLs">
                    <span data-slotcaret="${slot.id}" class="pp-caret">&#9656;</span>
                    <div data-slotthumb="${slot.id}" class="pp-thumb"></div>
                    <div class="pp-slotname">${slot.label}<span
                        data-slotstate="${slot.id}" class="pp-slotstate">Empty</span></div>
                    <button data-slotgrab="${slot.id}" class="pp-ghost"
                        title="Grab just this page's ${slot.label.toLowerCase()} and apply it">Grab</button>
                    <span data-slotclear="${slot.id}" class="pp-x" title="Clear this slot">&times;</span>
                </div>
                <div data-slotbody="${slot.id}" class="pp-slotbody" style="display:none;">
                    ${kindToggle}${fieldGroups}${info}
                </div>
            </div>`;
        }).join('');
    }

    function versionRank(text) {
        return (text || '0').split('.').map(n => parseInt(n, 10) || 0);
    }

    function isNewerThan(a, b) {
        const left = versionRank(a);
        const right = versionRank(b);
        for (let i = 0; i < Math.max(left.length, right.length); i++) {
            const diff = (left[i] || 0) - (right[i] || 0);
            if (diff) return diff > 0;
        }
        return false;
    }

    async function createPanel() {
        // The version sits in @name, so each release installs as its own script
        // rather than an update and two can be enabled at once. Newer wins,
        // rather than whichever happened to load first.
        const existing = document.getElementById('pp-panel');
        if (existing) {
            if (!isNewerThan(SCRIPT_VERSION, existing.dataset.ppVersion)) return;
            console.log('[previewer] replacing panel from older version', existing.dataset.ppVersion);
            existing.remove();
        }

        snapshotPage();

        // Each site's global CSS reaches into the panel — form controls don't
        // inherit fonts, and the store styles them differently from the
        // community pages. Pin them so both look the same.
        if (!document.getElementById('pp-style')) {
            const style = document.createElement('style');
            style.id = 'pp-style';
            // The look sits on top of the very thing being judged, so it stays
            // quiet: Steam's blues, a mostly opaque glass, no colour of its
            // own beyond the accent. Muted text is #9aa9b6, not Steam's
            // #7a8b99, which misses 4.5:1 contrast on this background.
            // "Motiva Sans" is Steam's own font, already loaded by its pages;
            // naming it costs no request.
            style.textContent = [
                '#pp-panel, #pp-panel * { font-family: "Motiva Sans", Arial, Helvetica, sans-serif !important;',
                '  box-sizing: border-box; letter-spacing: normal !important;',
                '  text-transform: none !important; }',
                '#pp-panel { background: rgba(22, 32, 45, 0.9); color: #dfe8ef; font-size: 12px;',
                '  -webkit-backdrop-filter: blur(14px) saturate(140%); backdrop-filter: blur(14px) saturate(140%);',
                '  border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 12px;',
                '  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 16px 40px rgba(0, 0, 0, 0.45),',
                '    0 2px 8px rgba(0, 0, 0, 0.3); }',
                '#pp-panel input[type="text"] { font-size: 12px !important; height: 28px; padding: 0 8px;',
                '  color: #dfe8ef !important; background: rgba(0, 0, 0, 0.25) !important;',
                '  border: 1px solid rgba(255, 255, 255, 0.08) !important; border-radius: 6px; outline: none; }',
                '#pp-panel input[type="text"]:focus { border-color: rgba(102, 192, 244, 0.6) !important; }',
                '#pp-panel input[type="text"]::placeholder { color: #9aa9b6; font-style: normal; }',
                '#pp-panel input.pp-rename { width: 100%; height: 22px; padding: 0 6px; }',
                '#pp-panel input[type="checkbox"], #pp-panel input[type="radio"] { accent-color: #66c0f4; }',
                '#pp-panel button:focus-visible, #pp-panel [tabindex]:focus-visible' +
                    ' { outline: 2px solid #66c0f4; outline-offset: 1px; }',
                '#pp-panel ::-webkit-scrollbar { width: 8px; }',
                '#pp-panel ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); border-radius: 4px; }',

                // Header. The short title only shows when collapsed.
                '#ppHeader { display: flex; align-items: center; gap: 8px; margin: -2px 0 12px;' +
                    ' cursor: move; user-select: none; }',
                '#ppHeader .pp-title { flex: 1; font-size: 13px; font-weight: 600; color: #fff; white-space: nowrap; }',
                '#ppHeader .pp-title-short { display: none; }',
                '#ppCollapse { flex: none; display: flex; align-items: center; justify-content: center;' +
                    ' width: 22px; height: 22px; border-radius: 6px; cursor: pointer; font-size: 10px;' +
                    ' color: #c4d2dd; background: rgba(255, 255, 255, 0.06); }',
                '#ppCollapse:hover { background: rgba(255, 255, 255, 0.14); }',

                // Buttons: one shape, four weights.
                '#pp-panel .pp-btn { height: 30px; padding: 0 12px; cursor: pointer; font-size: 12px;' +
                    ' font-weight: 600; line-height: normal !important; color: #dfe8ef;' +
                    ' background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.08);' +
                    ' border-radius: 8px; transition: background 0.12s, border-color 0.12s; }',
                '#pp-panel .pp-btn:hover { background: rgba(255, 255, 255, 0.13); }',
                '#pp-panel .pp-btn:disabled { opacity: 0.4; cursor: default; }',
                '#pp-panel .pp-btn:disabled:hover { background: rgba(255, 255, 255, 0.07); }',
                '#pp-panel .pp-btn-primary, #pp-panel .pp-btn.pp-latched { color: #0f1b27; font-weight: 700;' +
                    ' border-color: transparent; background: linear-gradient(#7accf7, #5cb7ee);' +
                    ' box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 2px 6px rgba(26, 120, 180, 0.35); }',
                '#pp-panel .pp-btn-primary:hover, #pp-panel .pp-btn.pp-latched:hover' +
                    ' { background: linear-gradient(#8ad4f9, #6cc0f1); }',
                '#pp-panel .pp-btn-accent { color: #a9dcf9; background: rgba(102, 192, 244, 0.12);' +
                    ' border-color: rgba(102, 192, 244, 0.4); }',
                '#pp-panel .pp-btn-accent:hover { background: rgba(102, 192, 244, 0.2); }',
                '#pp-panel .pp-btn-small { height: 26px; font-size: 11px; border-radius: 6px; }',
                '#pp-panel .pp-btn-danger { color: #f0c4c4; background: rgba(201, 79, 79, 0.18);' +
                    ' border-color: rgba(201, 79, 79, 0.35); }',
                '#pp-panel .pp-btn-danger:hover { background: rgba(201, 79, 79, 0.3); }',
                '#ppNuke { color: #e0a3a3; background: rgba(0, 0, 0, 0.35); border-color: rgba(201, 79, 79, 0.25); }',
                '#ppNuke.pp-armed, #ppNuke.pp-armed:hover { color: #ffdede; background: #7a1f1f; }',
                '#pp-panel .pp-ghost { flex: none; height: 24px; padding: 0 8px; cursor: pointer;' +
                    ' font-size: 11px; font-weight: 600; color: #66c0f4; background: transparent;' +
                    ' border: none; border-radius: 6px; }',
                '#pp-panel .pp-ghost:hover { background: rgba(102, 192, 244, 0.14); }',
                '#pp-panel .pp-kbd { display: inline-flex; align-items: center; justify-content: center;' +
                    ' min-width: 16px; height: 16px; padding: 0 3px; border-radius: 4px; font-size: 10px;' +
                    ' font-weight: 400; color: inherit; opacity: 0.8; border: 1px solid currentColor; }',

                // Section labels and the inset boxes they head.
                '#pp-panel .pp-label { display: flex; justify-content: space-between; margin: 0 2px 6px;' +
                    ' font-size: 10px; font-weight: 600; letter-spacing: 0.08em !important; color: #9aa9b6; }',
                '#pp-panel .pp-group { background: rgba(0, 0, 0, 0.2); border: 1px solid rgba(255, 255, 255, 0.06);' +
                    ' border-radius: 8px; overflow: hidden; }',
                '#ppPresetList { max-height: 182px; overflow-y: auto; scrollbar-width: thin;' +
                    ' scrollbar-color: rgba(255, 255, 255, 0.18) transparent; }',
                '#pp-panel .pp-empty { padding: 10px; font-size: 11px; color: #9aa9b6; }',
                '#pp-panel .pp-thumb { width: 40px; height: 24px; flex: none; border-radius: 4px; overflow: hidden;' +
                    ' display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.3);' +
                    ' outline: 1px solid rgba(255, 255, 255, 0.12); outline-offset: -1px; }',
                '#pp-panel .pp-thumb > img, #pp-panel .pp-thumb > video' +
                    ' { width: 100%; height: 100%; object-fit: cover; display: block; }',
                '#pp-panel .pp-ph { font-size: 9px; color: #9aa9b6; }',
                // The slot clear and preset delete are full-height boxes at the
                // row's right edge, so show where they start: a near miss used
                // to expand the slot row, or apply the preset.
                '#pp-panel .pp-x { flex: none; align-self: stretch; display: flex; align-items: center;' +
                    ' justify-content: center; width: 32px; cursor: pointer; color: #9aa9b6; font-size: 15px;' +
                    ' line-height: 1; border-left: 1px solid rgba(255, 255, 255, 0.06); }',
                '#pp-panel .pp-x:hover { color: #ff8a8a; background: rgba(255, 255, 255, 0.07); }',

                // Preset rows. The one matching what's applied is tinted.
                '#pp-panel .pp-prow { display: flex; align-items: center; gap: 8px; min-height: 36px;' +
                    ' padding-left: 8px; cursor: pointer; }',
                '#pp-panel .pp-prow + .pp-prow { border-top: 1px solid rgba(255, 255, 255, 0.06); }',
                '#pp-panel .pp-prow:hover { background: rgba(255, 255, 255, 0.05); }',
                '#pp-panel .pp-prow.pp-applied { background: rgba(102, 192, 244, 0.1); }',
                '#pp-panel .pp-prow.pp-applied:hover { background: rgba(102, 192, 244, 0.16); }',
                '#pp-panel .pp-prow .pp-kbd { flex: none; color: #b4c3cf; border-color: rgba(255, 255, 255, 0.16); opacity: 1; }',
                '#pp-panel .pp-prow .pp-kbd:empty { border-color: transparent; }',
                '#pp-panel .pp-pname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
                '#pp-panel .pp-tag { flex: none; display: none; font-size: 10px; color: #a9dcf9; }',
                '#pp-panel .pp-applied .pp-tag { display: inline; }',

                // Slot rows.
                '#pp-panel .pp-slot + .pp-slot { border-top: 1px solid rgba(255, 255, 255, 0.06); }',
                '#pp-panel .pp-slothead { display: flex; align-items: center; gap: 8px; min-height: 40px;' +
                    ' padding-left: 8px; cursor: pointer; user-select: none; }',
                '#pp-panel .pp-slothead:hover { background: rgba(255, 255, 255, 0.04); }',
                '#pp-panel .pp-caret { flex: none; width: 8px; font-size: 9px; color: #9aa9b6; }',
                '#pp-panel .pp-slotname { flex: 1; min-width: 0; line-height: 1.25; }',
                '#pp-panel .pp-slotstate { display: block; font-size: 10px; color: #9aa9b6;' +
                    ' overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
                '#pp-panel .pp-slotstate.pp-on { color: #9fd3a4; }',
                '#pp-panel .pp-slotbody { padding: 2px 8px 8px 24px; }',
                '#pp-panel .pp-slotbody input[type="text"] { width: 100%; margin-bottom: 6px; }',
                '#pp-panel .pp-slotbody label { margin-right: 12px; cursor: pointer; }',
                '#pp-panel .pp-muted { font-size: 11px; color: #9aa9b6; }',

                // Undo bar, footer, Advanced.
                '#ppUndoBar { align-items: center; gap: 8px; margin-bottom: 8px; padding: 6px 6px 6px 10px;' +
                    ' font-size: 11px; background: rgba(102, 192, 244, 0.12);' +
                    ' border: 1px solid rgba(102, 192, 244, 0.35); border-radius: 8px; }',
                '#ppUndoDismiss { flex: none; cursor: pointer; color: #9aa9b6; padding: 0 4px; font-size: 14px; }',
                '#ppUndoDismiss:hover { color: #fff; }',
                '#pp-panel .pp-foot { display: flex; align-items: flex-start; gap: 10px; margin-top: 12px;' +
                    ' padding-top: 10px; border-top: 1px solid rgba(255, 255, 255, 0.06); }',
                '#ppStatus { flex: 1; min-width: 0; min-height: 14px; font-size: 11px; color: #9fd3a4;' +
                    ' word-break: break-word; }',
                '#ppStatus.pp-error { color: #ff8a8a; }',
                '#ppStatus.pp-fading { opacity: 0; transition: opacity 0.6s; }',
                '#ppAdvToggle { flex: none; font-size: 11px; color: #9aa9b6; cursor: pointer; user-select: none; }',
                '#ppAdvToggle:hover { color: #dfe8ef; }',
                '#ppAdvanced { margin-top: 8px; padding: 10px; }',
                '#ppAdvanced label { display: block; font-size: 11px; cursor: pointer; color: #b4c3cf; }',
                '#ppAdvanced label + label { margin-top: 8px; }',
                '#ppAdvanced .pp-hint { display: none; color: #d9a55a; }',
                '#ppTextOutArea { width: 100%; font-size: 10px; background: rgba(0, 0, 0, 0.3); color: #dfe8ef;' +
                    ' border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 6px; resize: vertical; }',

                // Collapsed, the panel is just its title bar: a small pill,
                // faded until hovered, so it stays out of the way of the look
                // you're trying on. !important beats the inline width and
                // padding the expanded panel uses.
                '#pp-panel.pp-collapsed { width: auto !important; padding: 4px 4px 4px 10px !important;' +
                    ' border-radius: 999px; opacity: 0.5; transition: opacity 0.15s; }',
                '#pp-panel.pp-collapsed:hover { opacity: 1; }',
                '#pp-panel.pp-collapsed #ppHeader { margin: 0; }',
                '#pp-panel.pp-collapsed .pp-title-full { display: none; }',
                '#pp-panel.pp-collapsed .pp-title-short { display: inline; }',
                '#pp-panel.pp-collapsed #ppCollapse { border-radius: 999px; }',
            ].join('\n');
            (document.head || document.documentElement).appendChild(style);
        }

        const panel = document.createElement('div');
        panel.id = 'pp-panel';
        panel.dataset.ppVersion = SCRIPT_VERSION;
        // Steam's modal renders a full-screen overlay element that sat on top
        // of this panel: clicks landed on the backdrop instead of our buttons
        // (the giveaway was the cursor staying an arrow over them), and the
        // backdrop then dismissed the preview. Both are fixed children of
        // <body>, so they share a stacking context and the larger z-index
        // simply wins.
        // left/bottom/margin/overflow are pinned because the popover UA styles
        // (used below to reach the top layer) set inset:0 and margin:auto,
        // which would otherwise drag the panel to the left edge.
        panel.style.cssText = `
            position: fixed; top: 10px; right: 10px; left: auto; bottom: auto;
            margin: 0; overflow: visible; z-index: 2147483646;
            padding: 12px; width: 320px;
        `;
        // The look lives in #pp-style above; inline styles here are layout only.
        panel.innerHTML = `
            <div id="ppHeader" title="Drag to move, double-click to put it back in the corner">
                <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" style="flex:none;">
                    <g fill="#9aa9b6"><circle cx="2" cy="2" r="1"/><circle cx="6" cy="2" r="1"/>
                    <circle cx="2" cy="6" r="1"/><circle cx="6" cy="6" r="1"/>
                    <circle cx="2" cy="10" r="1"/><circle cx="6" cy="10" r="1"/></g></svg>
                <div class="pp-title"><span class="pp-title-full">Try-On for Steam Profiles</span><span
                    class="pp-title-short">Try-On</span></div>
                <span id="ppCollapse" title="Collapse">&#9662;</span>
            </div>
            <div id="ppBody">
                <button id="ppGrab" class="pp-btn pp-btn-accent" style="display:block; width:100%; height:32px; margin-bottom:14px;"
                    title="Fill every slot with what this page is already using. Each row has its own Grab for just that item.">Grab all from this page</button>

                <div class="pp-label"><span>PRESETS</span><span id="ppPresetCount"></span></div>
                <div id="ppPresetList" class="pp-group" style="margin-bottom:8px;"></div>
                <div id="ppUndoBar" style="display:none;">
                    <span id="ppUndoMsg" style="flex:1; min-width:0;"></span>
                    <button id="ppUndoBtn" class="pp-btn pp-btn-primary pp-btn-small" style="flex:none; height:24px;"
                        title="Undo the change described here">Undo</button>
                    <span id="ppUndoDismiss" title="Dismiss">&times;</span>
                </div>
                <div style="display:flex; gap:6px; margin-bottom:16px;">
                    <input id="ppPresetName" type="text" placeholder="Preset name (optional)"
                        style="flex:1; min-width:0; height:30px;">
                    <button id="ppPresetSave" class="pp-btn" style="flex:none;"
                        title="Save the filled slots as a preset. Uses what's applied if the fields are empty.">Save</button>
                </div>

                <div class="pp-label"><span>THIS LOOK</span></div>
                <div id="ppSlots" class="pp-group">${slotRowsMarkup()}</div>

                <div id="ppActions" style="display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:6px; margin-top:14px;">
                    <button id="ppApply" class="pp-btn pp-btn-primary" style="height:34px;"
                        title="Apply every slot that has URL(s) filled in">Apply</button>
                    <button id="ppClear" class="pp-btn" style="height:34px;"
                        title="Remove everything you've applied and put the page back">Clear</button>
                    <button id="ppPeek" class="pp-btn" style="height:34px;"
                        title="Hold to see this page's own look (or hold P). Press O to toggle it and stay.">Peek <span class="pp-kbd">P</span></button>
                </div>

                <div class="pp-foot">
                    <div id="ppStatus"></div>
                    <div id="ppAdvToggle" title="Settings you shouldn't normally need">Advanced &#9656;</div>
                </div>
                <div id="ppAdvanced" class="pp-group" style="display:none;">
                    <label title="Press 1-9 anywhere on the page to apply that preset. Numbers follow the list order.">
                        <input id="ppKeys" type="checkbox" checked> Number keys apply presets<span
                            id="ppKeysHint" class="pp-hint"> \u2014 default: on</span>
                    </label>
                    <label title="Off by default \u2014 deleting a preset can be undone.">
                        <input id="ppConfirm" type="checkbox"> Ask before deleting a preset<span
                            id="ppConfirmHint" class="pp-hint"> \u2014 default: off</span>
                    </label>
                    <label title="Puts your changes back if the page resets them, or if Steam swaps the page content without a reload.">
                        <input id="ppAuto" type="checkbox" checked> Keep applied while browsing<span
                            id="ppAutoHint" class="pp-hint"> \u2014 default: on</span>
                    </label>
                    <label title="Off by default: on other people's profiles and Steam's item previews the panel only grabs, and Apply sends to your own profile tabs instead.">
                        <input id="ppEverywhere" type="checkbox"> Apply on every profile<span
                            id="ppEverywhereHint" class="pp-hint"> \u2014 default: off</span>
                    </label>
                    <div style="display:flex; gap:6px; margin-top:10px;">
                        <button id="ppExport" class="pp-btn pp-btn-small" style="flex:1;"
                            title="Download all presets as a .json file">Export</button>
                        <button id="ppImport" class="pp-btn pp-btn-small" style="flex:1;"
                            title="Add presets from a .json file. Existing presets are kept.">Import</button>
                    </div>
                    <input id="ppImportFile" type="file" accept="application/json,.json" style="display:none;">
                    <button id="ppDeleteAll" class="pp-btn pp-btn-small pp-btn-danger" style="width:100%; margin-top:6px;"
                        title="Delete every saved preset. Always asks first.">Delete all presets</button>
                    <button id="ppReset" class="pp-btn pp-btn-small" style="width:100%; margin-top:6px;"
                        title="Restore default settings. Saved presets are kept.">Reset settings to defaults</button>
                    <button id="ppDiag" class="pp-btn pp-btn-small" style="width:100%; margin-top:6px;"
                        title="Copy measurements of this page's own look, for debugging">Copy sizing diagnostics</button>
                    <button id="ppReport" class="pp-btn pp-btn-small" style="width:100%; margin-top:6px;"
                        title="Opens a GitHub issue filled in with what the panel sees here, personal details removed. Nothing is sent until you submit it.">Report a problem</button>
                    <div style="margin-top:12px; padding-top:10px; border-top:1px solid rgba(255,255,255,0.06);">
                        <button id="ppNuke" class="pp-btn pp-btn-small" style="width:100%;"
                            title="Erases presets, settings, panel position and everything applied. A backup is kept so it can be undone.">Erase everything</button>
                    </div>
                </div>

                <div id="ppTextOut" style="display:none; margin-top:8px;">
                    <div id="ppTextOutLabel" class="pp-muted" style="margin-bottom:4px;"></div>
                    <textarea id="ppTextOutArea" readonly rows="5"></textarea>
                    <button id="ppTextOutClose" class="pp-btn pp-btn-small" style="width:100%; margin-top:4px;"
                        title="Hide this text box">Close</button>
                </div>
            </div>
        `;
        // Read before the panel goes in, or a hidden panel flashes on load.
        let panelHidden = HAS_EXTENSION_RUNTIME && (await store.get(HIDDEN_KEY, '0')) === '1';
        panel.style.display = panelHidden ? 'none' : '';
        document.body.appendChild(panel);

        const $ = sel => panel.querySelector(sel);
        statusEl = $('#ppStatus');
        // Re-marks the applied preset; set once the preset list exists. Slot
        // rows refresh before that, so it starts as a no-op.
        let onSlotsChanged = () => {};

        // Stays up for good: this copy can still paint, but can't save or
        // sync anymore, and nothing else on screen would say why.
        onContextLost = () => setStandingNote('lost',
            'Try-On was updated or reloaded. Reload this tab to keep using it.');
        if (contextLostReported) onContextLost();

        const presetList = $('#ppPresetList');
        const presetNameInput = $('#ppPresetName');
        const undoBar = $('#ppUndoBar');
        const undoMsg = $('#ppUndoMsg');
        const autoInput = $('#ppAuto');
        const autoHint = $('#ppAutoHint');
        const confirmInput = $('#ppConfirm');
        const confirmHint = $('#ppConfirmHint');
        const keysInput = $('#ppKeys');
        const keysHint = $('#ppKeysHint');
        const everywhereInput = $('#ppEverywhere');
        const everywhereHint = $('#ppEverywhereHint');
        const importFile = $('#ppImportFile');
        const nukeBtn = $('#ppNuke');
        const textOut = $('#ppTextOut');
        const textOutLabel = $('#ppTextOutLabel');
        const textOutArea = $('#ppTextOutArea');
        const panelBody = $('#ppBody');
        const collapseBtn = $('#ppCollapse');
        const advancedBox = $('#ppAdvanced');
        const advancedToggle = $('#ppAdvToggle');

        // forReport leaves out the dialog's text, which can include the
        // viewer's name and Points balance.
        function storeDiagnostics(forReport) {
            const modal = storeModal();
            const preview = storePreviewValue();
            const lines = [
                'url: ' + location.href,
                'modal found: ' + (modal ? 'yes' : 'no'),
                'detected slot: ' + (preview ? (preview.slotId || '(none)') : '(no preview)'),
                'preview iframe: ' + (modal && modal.querySelector('iframe[src*="previewprofile=1"]')
                    ? modal.querySelector('iframe[src*="previewprofile=1"]').getAttribute('src') : 'none'),
                'bundle: ' + (preview && preview.bundle
                    ? Object.keys(preview.bundle).join(', ') + '\n  ' +
                      JSON.stringify(preview.bundle, null, 1).replace(/\n/g, '\n  ')
                    : 'none'),
                'value: ' + (preview ? JSON.stringify(preview.value) : 'none'),
            ];

            // What the type detection is actually reading, level by level —
            // this is the part that decides which slot an item lands in.
            if (preview && preview.mediaEl) {
                lines.push('media: <' + preview.mediaEl.tagName.toLowerCase() + '> ' +
                    (preview.mediaEl.getAttribute('src') || preview.mediaEl.getAttribute('poster') || ''));
                let node = preview.mediaEl;
                for (let depth = 0; node && depth < 5; depth++) {
                    const text = (node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140);
                    const hits = STORE_TYPE_PATTERNS
                        .filter(entry => entry.test.test(node.textContent || ''))
                        .map(entry => entry.slot);
                    lines.push('  level ' + depth + ' <' + node.tagName.toLowerCase() + '.' +
                        (node.className || '').toString().split(' ')[0] + '>' +
                        ' matches[' + (hits.join(',') || '-') + ']' +
                        (forReport ? '' : ': ' + (text || '(no text)')));
                    node = node.parentElement;
                }
            }
            lines.push('cached preview: ' + (lastStorePreview ? JSON.stringify(lastStorePreview.value) : 'none'));
            if (modal) {
                const link = pageOne(modal, 'a[href*="/points/shop/app/"]');
                lines.push('app link: ' + (link ? link.getAttribute('href') : 'none'));
                lines.push('videos in modal: ' + pageAll(modal, 'video').length);
                lines.push('images in modal: ' + pageAll(modal, 'img').length);
                const sources = pageAll(modal, 'source')
                    .map(x => x.getAttribute('src')).filter(Boolean);
                lines.push('modal sources:\n  ' + (sources.join('\n  ') || 'none'));
            }
            if (modal) {
                const bgEls = pageAll(modal, '[style*="background-image"]');
                lines.push('modal background-image elements: ' + bgEls.length);
                // Whether a background tiles is decided by this styling, not by
                // its URL, so show it both as Steam wrote it and as it computes.
                for (const el of bgEls) {
                    const cs = window.getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    lines.push('  <' + el.tagName.toLowerCase() + '.' +
                        (el.className || '').toString().split(' ')[0] + '> ' +
                        Math.round(rect.width) + 'x' + Math.round(rect.height));
                    lines.push('    inline style: ' + (el.getAttribute('style') || ''));
                    lines.push('    computed: size=' + cs.backgroundSize + ' repeat=' + cs.backgroundRepeat +
                        ' position=' + cs.backgroundPosition + ' attachment=' + cs.backgroundAttachment);
                    const tile = tileStyleOf(el);
                    lines.push('    tiled: ' + (tile ? 'yes, ' + tile.size : 'no'));
                }
            }
            lines.push('item media anywhere on page: ' +
                Array.from(document.querySelectorAll('source, img, video'))
                    .filter(x => ITEM_ASSET.test(x.getAttribute('src') || x.getAttribute('poster') || ''))
                    .length);
            return lines.join('\n');
        }

        // A tile is a small image repeated; a normal background is a full-size
        // picture. Only the loaded image can say which, so D waits for it.
        function imageSize(url) {
            return new Promise((resolve) => {
                const img = new Image();
                const timer = setTimeout(() => resolve('timed out'), 3000);
                img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth + 'x' + img.naturalHeight); };
                img.onerror = () => { clearTimeout(timer); resolve('failed to load'); };
                img.src = url;
            });
        }

        async function showStoreDiagnostics() {
            let report = storeDiagnostics();
            const modal = storeModal();
            const urls = modal
                ? pageAll(modal, '[style*="background-image"]')
                    .map(el => urlFromCssValue(el.getAttribute('style') || '')).filter(Boolean)
                : [];
            for (const url of urls) report += '\nimage natural size: ' + (await imageSize(url)) + '  ' + url;
            console.log('[previewer] store diagnostics\n' + report);
            showTextFallback('What the panel can see:', report);
        }

        // Grabbing on the store writes into the applied set rather than just
        // the fields, so profile tabs pick it up through the same cross-tab
        // sync that already exists — no Save step, no reload.
        async function storeStage(slotId, value) {
            let saved = {};
            try {
                const raw = await store.get(STATE_KEY, '');
                saved = raw ? (JSON.parse(raw) || {}) : {};
            } catch (e) {
                saved = {};
            }
            if (value) saved[slotId] = value;
            else delete saved[slotId];
            await store.set(STATE_KEY, JSON.stringify(saved));
        }

        // ---------------- slot field plumbing ----------------

        function slotKind(slotId) {
            const slot = SLOT_BY_ID[slotId];
            if (slot.kinds.length === 1) return slot.kinds[0];
            const checked = panel.querySelector(`input[name="ppKind_${slotId}"]:checked`);
            return checked ? checked.value : slot.kinds[0];
        }

        function setSlotKind(slotId, kind) {
            const slot = SLOT_BY_ID[slotId];
            if (slot.kinds.length > 1) {
                for (const radio of panel.querySelectorAll(`input[name="ppKind_${slotId}"]`)) {
                    radio.checked = radio.value === kind;
                }
            }
            for (const group of panel.querySelectorAll(`[data-fields="${slotId}"]`)) {
                group.style.display = group.dataset.kind === kind ? '' : 'none';
            }
        }

        // A theme has no inputs to hold it, so it lives here between Grab and
        // Apply — the same role the text fields play for the other slots.
        const slotDrafts = {};

        // Nor does a URL field have anywhere to keep a tile's sizing, so it
        // rides alongside, tied to the URL it came with: edit the URL and it
        // no longer applies.
        const slotTiles = {};

        function withTile(slotId, value) {
            const held = slotTiles[slotId];
            if (value && value.kind === 'image' && held && held.url === normalizeUrl(value.url)) {
                value.tile = held.tile;
            }
            return value;
        }

        function updateSlotInfo(slotId) {
            const info = panel.querySelector(`[data-slotinfo="${slotId}"]`);
            if (!info) return;
            const draft = slotDrafts[slotId];
            info.textContent = draft
                ? (themeLabel(draft) || 'Grabbed') + ' \u2014 press Apply'
                : 'Nothing grabbed yet \u2014 press Grab on a page using the theme you want.';
            const appid = themeAppId(draft);
            if (appid && appNames[appid] === undefined) {
                resolveAppName(appid).then(name => { if (name) updateSlotInfo(slotId); });
            }
        }

        function fieldInput(slotId, kind, key) {
            return panel.querySelector(`input[data-slot="${slotId}"][data-kind="${kind}"][data-field="${key}"]`);
        }

        function readSlotFields(slotId) {
            const kind = slotKind(slotId);
            if (!(KIND_FIELDS[kind] || []).length) return slotDrafts[slotId] || null;
            const value = { kind };
            for (const field of KIND_FIELDS[kind]) {
                value[field.key] = normalizeUrl(fieldInput(slotId, kind, field.key).value);
                fieldInput(slotId, kind, field.key).value = value[field.key];
            }
            return normalizeValue(withTile(slotId, value));
        }

        function writeSlotFields(slotId, value) {
            if (!value) return;
            const tile = value.kind === 'image' ? cleanTile(value.tile) : null;
            slotTiles[slotId] = tile ? { url: normalizeUrl(value.url), tile } : null;
            setSlotKind(slotId, value.kind);
            if (!(KIND_FIELDS[value.kind] || []).length) {
                slotDrafts[slotId] = value;
                updateSlotInfo(slotId);
            } else {
                for (const field of KIND_FIELDS[value.kind]) {
                    fieldInput(slotId, value.kind, field.key).value = value[field.key] || '';
                }
            }
            draftChanged();
        }

        function clearSlotFields(slotId) {
            slotDrafts[slotId] = null;
            slotTiles[slotId] = null;
            updateSlotInfo(slotId);
            const slot = SLOT_BY_ID[slotId];
            for (const kind of slot.kinds) {
                for (const field of KIND_FIELDS[kind]) fieldInput(slotId, kind, field.key).value = '';
            }
            draftChanged();
        }

        function readAllFields() {
            const out = {};
            for (const slot of SLOTS) {
                const value = readSlotFields(slot.id);
                if (value) out[slot.id] = value;
            }
            return out;
        }

        // ---------------- shared draft ----------------
        //
        // What's in the fields is one draft shared by every tab, like the
        // presets: grab on the store, and your profile tab's fields show it
        // before anything is applied. Last write wins.

        let draftJson = '';
        let draftTimer = null;
        let draftFromRemote = false;

        // The fields as typed. readSlotFields normalises and writes back into
        // the input, which would rewrite a URL mid-keystroke.
        function rawSlotFields(slotId) {
            const kind = slotKind(slotId);
            if (!(KIND_FIELDS[kind] || []).length) return slotDrafts[slotId] || null;
            const value = { kind };
            let filled = false;
            for (const field of KIND_FIELDS[kind]) {
                value[field.key] = fieldInput(slotId, kind, field.key).value;
                if (value[field.key].trim()) filled = true;
            }
            return filled ? withTile(slotId, value) : null;
        }

        function draftChanged() {
            if (draftFromRemote) return;
            clearTimeout(draftTimer);
            draftTimer = setTimeout(() => {
                const draft = {};
                for (const slot of SLOTS) {
                    const value = rawSlotFields(slot.id);
                    if (value) draft[slot.id] = value;
                }
                const json = JSON.stringify(draft);
                if (json === draftJson) return;
                draftJson = json;
                store.set(DRAFT_KEY, json);
            }, 250);
        }

        function showDraft(raw) {
            let draft = {};
            try { draft = raw ? (JSON.parse(raw) || {}) : {}; } catch (e) { return; }
            draftJson = raw || '';
            draftFromRemote = true;
            try {
                for (const slot of SLOTS) {
                    if (draft[slot.id]) writeSlotFields(slot.id, draft[slot.id]);
                    else clearSlotFields(slot.id);
                }
            } finally {
                draftFromRemote = false;
            }
            refreshAllRows();
        }

        // The #t=0.1 fragment is only a hint — whether the browser seeks and
        // paints that frame depends on how the load went, which is why
        // thumbnails filled in sometimes and not others. Ask explicitly.
        function primeThumbVideo(vid) {
            vid.addEventListener('loadedmetadata', () => {
                try { if (vid.paused) vid.currentTime = 0.1; } catch (e) {}
            });
        }

        function refreshSlotRow(slotId) {
            const state = slotState[slotId];
            const label = panel.querySelector(`[data-slotstate="${slotId}"]`);
            const thumb = panel.querySelector(`[data-slotthumb="${slotId}"]`);
            onSlotsChanged();
            label.textContent = state.active ? 'Applied: ' + state.active.kind : 'Empty';
            label.classList.toggle('pp-on', !!state.active);
            thumb.innerHTML = '';
            // Themes paint the thumb with an inline background colour, and
            // emptying its children doesn't remove that.
            thumb.style.background = '';
            thumb.title = '';
            const value = state.active || readSlotFields(slotId);
            if (!value) return;
            if (!state.active) label.textContent = 'Grabbed, not applied';

            if (value.kind === 'theme') {
                const swatch = (value.vars || {})['--color-showcase-header']
                    || (value.vars || {})['--gradient-background']
                    || (value.vars || {})['--gradient-left'];
                const appid = themeAppId(value);
                const sources = [];
                if (value.thumb) sources.push(value.thumb);
                if (appid) sources.push.apply(sources, capsuleUrls(appid));

                if (sources.length) {
                    const img = document.createElement('img');
                    let attempt = 0;
                    img.src = sources[0];
                    img.addEventListener('error', () => {
                        attempt++;
                        if (attempt < sources.length) { img.src = sources[attempt]; return; }
                        thumb.innerHTML = '';
                        if (swatch) thumb.style.background = swatch;
                    });
                    thumb.appendChild(img);
                } else if (swatch) {
                    thumb.style.background = swatch;
                } else {
                    const tag = document.createElement('span');
                    tag.textContent = 'THM';
                    tag.className = 'pp-ph';
                    thumb.appendChild(tag);
                }

                if (state.active) label.textContent = themeLabel(state.active);
                if (appid && appNames[appid] === undefined) {
                    resolveAppName(appid).then(name => { if (name) refreshSlotRow(slotId); });
                }
                return;
            }

            const still = valueStill(value);
            const clip = valueClip(value);

            // Video first. Checking for a poster first meant any clip that had
            // one became a plain <img>, so the background row never animated.
            if (clip) {
                const vid = document.createElement('video');
                if (still) vid.poster = still;   // instant resting frame
                vid.src = clip;
                vid.muted = true;
                vid.defaultMuted = true;
                vid.loop = true;
                vid.playsInline = true;
                vid.preload = 'metadata';
                vid.setAttribute('muted', '');
                vid.setAttribute('playsinline', '');
                vid.addEventListener('error', () => { thumb.innerHTML = ''; });
                primeThumbVideo(vid);
                thumb.appendChild(vid);
            } else if (still) {
                const img = document.createElement('img');
                img.src = still;
                img.addEventListener('error', () => { thumb.innerHTML = ''; });
                thumb.appendChild(img);
            }
            thumb.title = clip ? 'Hover the row to preview' : '';
        }

        function refreshAllRows() { for (const slot of SLOTS) refreshSlotRow(slot.id); }

        for (const slot of SLOTS) {
            const head = panel.querySelector(`[data-slothead="${slot.id}"]`);
            head.addEventListener('mouseenter', () => {
                const vid = head.querySelector('video');
                if (!vid) return;
                const pr = vid.play();
                if (pr && pr.catch) pr.catch(() => {});
            });
            head.addEventListener('mouseleave', () => {
                const vid = head.querySelector('video');
                if (!vid) return;
                vid.pause();
                try { vid.currentTime = 0.1; } catch (e) {}
            });

            head.addEventListener('click', async (e) => {
                if (e.target.dataset && (e.target.dataset.slotclear || e.target.dataset.slotgrab)) return;
                const open = openState();
                const was = open.slots.includes(slot.id);
                open.slots = was ? open.slots.filter(id => id !== slot.id) : open.slots.concat(slot.id);
                uiState.open = open;
                applyOpenState();
                await saveUiState();
            });
            // Grabs one slot and applies it straight away: a per-slot grab is
            // for building a look one page at a time, and applied slots
            // accumulate across pages without a separate Apply each time.
            panel.querySelector(`[data-slotgrab="${slot.id}"]`).addEventListener('click', async (e) => {
                e.stopPropagation();
                if (ON_STORE) {
                    // A whole-profile dialog embeds the real preview in a
                    // cross-origin iframe, so scraping the dialog only yields
                    // the item list's cropped thumbnails. Take this slot's
                    // piece out of the fetched preview instead.
                    const bundleModal = storeModal();
                    if (bundleModal && bundleModal.querySelector('iframe[src*="previewprofile=1"]')) {
                        setStatus('Reading the full preview\u2026', false);
                        let fetched = null;
                        try { fetched = await bundleFromPreviewFrame(bundleModal); }
                        catch (e) { console.warn('[previewer] preview fetch failed', e); }
                        if (fetched && fetched[slot.id]) {
                            writeSlotFields(slot.id, fetched[slot.id]);
                            refreshSlotRow(slot.id);
                            setStatus('Grabbed the ' + slot.label.toLowerCase() +
                                ' from this profile. Press Apply to send it to your profile tabs.', false);
                            return;
                        }
                        if (fetched) {
                            setStatus('This profile has no ' + slot.label.toLowerCase() + '.', true);
                            return;
                        }
                    }

                    // Whatever's previewed goes into the row you clicked, even
                    // if its type wasn't recognised — that's the escape hatch.
                    const preview = storePreviewValue() || lastStorePreview;
                    if (!preview) {
                        setStatus('Nothing captured \u2014 details below.', true);
                        showTextFallback('What the grab saw:', storeDiagnostics());
                        return;
                    }
                    writeSlotFields(slot.id, preview.value);
                    refreshSlotRow(slot.id);

                    // Warn rather than block. Detection leans on Steam's class
                    // names and has been wrong before, so the row buttons stay
                    // the escape hatch — and putting a mini profile artwork in
                    // the background slot is a legitimate thing to want.
                    const detected = preview.slotId;
                    const mismatch = detected && detected !== slot.id && SLOT_BY_ID[detected];
                    setStatus('Grabbed as ' + slot.label.toLowerCase() +
                        (mismatch ? ' (this looks like ' + withArticle(SLOT_BY_ID[detected].label.toLowerCase()) + ')' : '') +
                        '. Press Apply to send it to your profile tabs.', !!mismatch);
                    return;
                }

                if (slot.volatile) setStatus('Loading the ' + slot.label.toLowerCase() + '\u2026', false);
                await refreshVolatileSnapshot(slot.id);
                const snap = pageSnapshot[slot.id];
                if (!snap || !snap.value) {
                    setStatus(slot.emptyHint
                        || ('This page has no ' + slot.label.toLowerCase() + ' of its own to grab.'), true);
                    return;
                }
                writeSlotFields(slot.id, snap.value);
                if (!applyHere()) {
                    refreshSlotRow(slot.id);
                    setStatus('Grabbed this profile\u2019s ' + slot.label.toLowerCase() +
                        '. Press Apply to send it to your profile tabs.', false);
                    return;
                }
                if (applySlot(slot.id, snap.value)) {
                    await store.set(STATE_KEY, JSON.stringify(activeSet()));
                    setStatus('Grabbed this page\u2019s ' + slot.label.toLowerCase() + '.', false);
                }
                refreshSlotRow(slot.id);
            });

            panel.querySelector(`[data-slotclear="${slot.id}"]`).addEventListener('click', async (e) => {
                e.stopPropagation();
                clearSlot(slot.id);
                clearSlotFields(slot.id);
                // A grab-only panel has nothing in activeSet(), so saving that
                // would wipe every slot on your profile tabs, not just this one.
                if (applyHere()) await store.set(STATE_KEY, JSON.stringify(activeSet()));
                else await storeStage(slot.id, null);
                refreshSlotRow(slot.id);
            });
            for (const radio of panel.querySelectorAll(`input[name="ppKind_${slot.id}"]`)) {
                radio.addEventListener('change', () => { setSlotKind(slot.id, radio.value); draftChanged(); });
            }
            for (const input of panel.querySelectorAll(`input[data-slot="${slot.id}"]`)) {
                input.addEventListener('input', draftChanged);
            }
        }

        // ---------------- text fallback ----------------

        function showTextFallback(label, text) {
            textOutLabel.textContent = label;
            textOutArea.value = text;
            textOut.style.display = '';
            textOutArea.focus();
            textOutArea.select();
        }

        $('#ppTextOutClose').addEventListener('click', () => {
            textOut.style.display = 'none';
            textOutArea.value = '';
        });

        // ---------------- grab / copy / apply / clear / peek ----------------

        $('#ppGrab').addEventListener('click', async () => {
            if (ON_STORE) {
                const preview = storePreviewValue() || lastStorePreview;
                if (!preview) {
                    setStatus('Nothing captured \u2014 details below.', true);
                    showTextFallback('What the grab saw:', storeDiagnostics());
                    return;
                }
                // A bundle fills every slot it covers, which is the point of
                // grabbing a whole game profile rather than one piece of it.
                const modal = storeModal();
                if (modal && modal.querySelector('iframe[src*="previewprofile=1"]')) {
                    setStatus('Reading the full preview\u2026', false);
                    let fetched = null;
                    try { fetched = await bundleFromPreviewFrame(modal); }
                    catch (e) { console.warn('[previewer] preview fetch failed', e); }
                    if (fetched) {
                        const ids = Object.keys(fetched);
                        for (const id of ids) {
                            writeSlotFields(id, fetched[id]);
                            refreshSlotRow(id);
                        }
                        setStatus('Grabbed ' + ids.length + ' items (' +
                            ids.map(id => SLOT_BY_ID[id].label.toLowerCase()).join(', ') +
                            '). Press Apply to send them to your profile tabs.', false);
                        return;
                    }
                    setStatus('Couldn\u2019t load the full preview, so this grab used the item list:' +
                        ' images may be smaller.', true);
                }

                if (preview.bundle) {
                    const ids = Object.keys(preview.bundle);
                    for (const id of ids) {
                        writeSlotFields(id, preview.bundle[id]);
                        refreshSlotRow(id);
                    }
                    setStatus('Grabbed ' + ids.length + ' items (' +
                        ids.map(id => SLOT_BY_ID[id].label.toLowerCase()).join(', ') +
                        '). Press Apply to send them to your profile tabs.', false);
                    return;
                }

                if (!preview.slotId) {
                    setStatus('Couldn\u2019t tell what kind of item that is \u2014 press Grab on the row you '
                        + 'want instead (' + SLOTS.map(x => x.label).join(', ') + ').', true);
                    return;
                }
                writeSlotFields(preview.slotId, preview.value);
                refreshSlotRow(preview.slotId);
                setStatus('Grabbed ' + (preview.title ? '"' + preview.title + '" ' : '') + 'as ' +
                    SLOT_BY_ID[preview.slotId].label.toLowerCase() +
                    '. Press Apply to send it to your profile tabs.', false);
                return;
            }

            let found = 0;
            for (const slot of SLOTS) await refreshVolatileSnapshot(slot.id);
            for (const slot of SLOTS) {
                const snap = pageSnapshot[slot.id];
                if (snap && snap.value) { writeSlotFields(slot.id, snap.value); found++; }
            }
            refreshAllRows();
            setStatus(found
                ? 'Grabbed ' + found + ' item' + (found === 1 ? '' : 's') + ' from this page. Press Apply to ' +
                    (applyHere() ? 'keep.' : 'send to your profile tabs.')
                : 'Nothing on this page to grab.', !found);
        });

        $('#ppApply').addEventListener('click', async () => {
            const values = readAllFields();
            const ids = Object.keys(values);
            if (!ids.length) { setStatus('Fill in at least one slot first, or press Grab.', true); return; }

            if (!applyHere()) {
                for (const id of ids) await storeStage(id, values[id]);
                refreshAllRows();
                setStatus('Sent ' + ids.length + ' item' + (ids.length === 1 ? '' : 's') +
                    ' to your profile tabs.', false);
                return;
            }
            let applied = 0;
            for (const id of ids) if (applySlot(id, values[id])) applied++;
            await store.set(STATE_KEY, JSON.stringify(activeSet()));
            refreshAllRows();
            // A failure has already said so; don't paint over it.
            if (applied === ids.length) {
                setStatus(applied === 1 ? SLOT_BY_ID[ids[0]].label + ' applied.'
                    : 'Applied ' + applied + ' items.', false);
            }
        });

        $('#ppClear').addEventListener('click', async () => {
            if (!applyHere()) {
                // Without this there's no way to undo a store grab from the
                // store — it just follows you to your profile tabs.
                await store.set(STATE_KEY, '');
                for (const slot of SLOTS) clearSlotFields(slot.id);
                refreshAllRows();
                setStatus('Cleared everywhere.', false);
                return;
            }

            clearAll();
            for (const slot of SLOTS) clearSlotFields(slot.id);
            await store.set(STATE_KEY, '');
            refreshAllRows();
        });

        // Held (button or P) ends on release; latched (O) stays put. Pressing
        // the button while latched is the obvious way back, so it unlatches.
        const peekBtn = $('#ppPeek');
        const peekPress = (e) => {
            e.preventDefault();
            if (peekLatched) peekEnd();
            else peekStart();
        };
        peekBtn.addEventListener('mousedown', peekPress);
        peekBtn.addEventListener('mouseup', peekRelease);
        peekBtn.addEventListener('mouseleave', peekRelease);
        peekBtn.addEventListener('touchstart', peekPress, { passive: false });
        peekBtn.addEventListener('touchend', peekRelease);
        window.addEventListener('blur', peekRelease);

        onPeekChange = () => {
            peekBtn.innerHTML = peekLatched ? 'Peeking <span class="pp-kbd">O</span>'
                : 'Peek <span class="pp-kbd">P</span>';
            peekBtn.classList.toggle('pp-latched', peekLatched);
        };

        document.addEventListener('keydown', (e) => {
            if (panelHidden) return;
            if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
            if (isTypingTarget(e.target)) return;
            if (e.key === 'p' || e.key === 'P') peekStart();
            else if (e.key === 'o' || e.key === 'O') peekToggle();
        });
        document.addEventListener('keyup', (e) => {
            if (e.key === 'p' || e.key === 'P') peekRelease();
        });

        // Steam's preview is a <dialog> opened with showModal(), so it lives in
        // the browser's TOP LAYER along with the full-viewport .ModalPosition
        // div inside it. Nothing outside that dialog can be above it — not a
        // huge z-index, not even a popover, since a modal dialog opened later
        // still wins the layer ordering.
        //
        // So go inside it. Anything inside the dialog renders in the top layer
        // too, and a click in there counts as inside the modal, so the preview
        // no longer dismisses itself. The panel keeps position:fixed, so it
        // stays put visually rather than jumping into the dialog's layout.
        let dockedTo = null;

        function dockPanel() {
            const host = storeModal() || document.body;
            if (panel.parentElement === host) return;

            host.appendChild(panel);
            dockedTo = host;

            // Deliberately NOT measured: Steam removes the dialog with the
            // panel still inside it, so at that moment the panel is detached
            // and every measurement reads zero — which parked it in the
            // top-left corner. Re-apply the position we already know instead.
            placePanel();

            // Moving a node makes the browser reload any <video> inside it, so
            // the thumbnails lose their seeked frame. Re-prime them rather
            // than re-rendering the lists, which would reset the scroll.
            for (const vid of panel.querySelectorAll('video')) {
                if (!vid.getAttribute('src')) continue;
                try { vid.load(); } catch (e) {}
            }
        }

        // The panel's canonical spot: wherever it was dragged to, or the
        // default top-right corner.
        function placePanel() {
            if (uiState.left === null || uiState.top === null) {
                panel.style.left = 'auto';
                panel.style.right = '10px';
                panel.style.top = '10px';
                panel.style.bottom = 'auto';
                return;
            }
            const [left, top] = clampToViewport(uiState.left, uiState.top);
            panel.style.left = left + 'px';
            panel.style.top = top + 'px';
            panel.style.right = 'auto';
        }

        if (ON_STORE) {
            // "Grab previewed item" is wrong for a whole-profile bundle.
            const grabBtn = $('#ppGrab');
            let grabLabel = '';
            function updateGrabLabel() {
                const modal = storeModal();
                const bundle = !!(modal && modal.querySelector('iframe[src*="previewprofile=1"]'));
                const next = bundle ? 'Grab whole profile' : 'Grab previewed item';
                if (next === grabLabel) return;
                grabLabel = next;
                grabBtn.textContent = next;
                grabBtn.title = bundle
                    ? 'Grab every part of this profile: background, avatar, frame, mini profile and theme'
                    : 'Grab whatever item preview is open (or press G)';
            }
            updateGrabLabel();
            setInterval(updateGrabLabel, 250);

            // Steam removes the dialog with the panel inside it, so waiting for
            // the next poll left the panel missing for a beat. React to the
            // removal itself; the interval stays as a backstop.
            let dockQueued = false;
            new MutationObserver(() => {
                if (dockQueued) return;
                dockQueued = true;
                requestAnimationFrame(() => {
                    dockQueued = false;
                    dockPanel();
                });
            }).observe(document.documentElement, { childList: true, subtree: true });
            setInterval(dockPanel, 250);

            // The reliable way in. Steam's preview covers the panel with a
            // full-screen layer, so the panel may not be clickable while one
            // is open — but keys still reach the document, and pressing one
            // isn't a click outside the preview, so it shouldn't dismiss it.
            document.addEventListener('keydown', (e) => {
                if (panelHidden) return;
                if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
                if (isTypingTarget(e.target)) return;
                if (e.key === 'g' || e.key === 'G') {
                    e.preventDefault();
                    $('#ppGrab').click();
                } else if (e.key === 'd' || e.key === 'D') {
                    e.preventDefault();
                    showStoreDiagnostics();
                }
            }, true);
        }

        // ---------------- panel chrome ----------------

        let uiState = { left: null, top: null, collapsed: false };

        async function saveUiState() { await store.set(UI_KEY, JSON.stringify(uiState)); }

        // Which slot rows are expanded, and whether Advanced is. Part of the
        // panel's UI state, so it survives reloads and follows other tabs.
        // Older saved states have no `open`: everything closed.
        function openState() {
            const open = uiState.open || {};
            return {
                slots: Array.isArray(open.slots) ? open.slots.filter(id => SLOT_BY_ID[id]) : [],
                advanced: !!open.advanced,
            };
        }

        function applyOpenState() {
            const open = openState();
            for (const slot of SLOTS) {
                const isOpen = open.slots.includes(slot.id);
                panel.querySelector(`[data-slotbody="${slot.id}"]`).style.display = isOpen ? '' : 'none';
                panel.querySelector(`[data-slotcaret="${slot.id}"]`).innerHTML = isOpen ? '&#9662;' : '&#9656;';
            }
            advancedBox.style.display = open.advanced ? '' : 'none';
            advancedToggle.innerHTML = 'Advanced ' + (open.advanced ? '&#9662;' : '&#9656;');
        }

        function applyCollapsed() {
            panelBody.style.display = uiState.collapsed ? 'none' : '';
            panel.classList.toggle('pp-collapsed', !!uiState.collapsed);
            collapseBtn.innerHTML = uiState.collapsed ? '&#9656;' : '&#9662;';
            collapseBtn.title = uiState.collapsed ? 'Expand' : 'Collapse';
        }

        function clampToViewport(left, top) {
            const w = panel.offsetWidth || 320;
            const h = panel.offsetHeight || 40;
            return [
                Math.max(0, Math.min(left, window.innerWidth - Math.min(w, window.innerWidth))),
                Math.max(0, Math.min(top, window.innerHeight - Math.min(h, window.innerHeight))),
            ];
        }

        function applyPosition() {
            if (uiState.left === null || uiState.top === null) return;
            const [left, top] = clampToViewport(uiState.left, uiState.top);
            panel.style.left = left + 'px';
            panel.style.top = top + 'px';
            panel.style.right = 'auto';
        }

        collapseBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            disarmNuke();
            uiState.collapsed = !uiState.collapsed;
            applyCollapsed();
            await saveUiState();
        });

        let panelDrag = null;
        $('#ppHeader').addEventListener('mousedown', (e) => {
            if (e.target === collapseBtn) return;
            const rect = panel.getBoundingClientRect();
            panelDrag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
            e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!panelDrag) return;
            panelDrag.moved = true;
            const [left, top] = clampToViewport(e.clientX - panelDrag.dx, e.clientY - panelDrag.dy);
            panel.style.left = left + 'px';
            panel.style.top = top + 'px';
            panel.style.right = 'auto';
        });
        document.addEventListener('mouseup', async () => {
            if (!panelDrag) return;
            // A click that didn't move anything mustn't pin the panel where
            // it is: in the default corner it's anchored to the right edge,
            // and a pinned copy stops following window resizes.
            const moved = panelDrag.moved;
            panelDrag = null;
            if (!moved) return;
            const rect = panel.getBoundingClientRect();
            uiState.left = rect.left;
            uiState.top = rect.top;
            await saveUiState();
        });
        // Back to the default top-right corner.
        $('#ppHeader').addEventListener('dblclick', async (e) => {
            if (e.target === collapseBtn) return;
            if (uiState.left === null && uiState.top === null) return;
            uiState.left = null;
            uiState.top = null;
            placePanel();
            await saveUiState();
        });

        advancedToggle.addEventListener('click', async () => {
            disarmNuke();
            const open = openState();
            open.advanced = !open.advanced;
            uiState.open = open;
            applyOpenState();
            await saveUiState();
        });

        // ---------------- undo ----------------

        let pendingUndo = null;
        let pendingDismiss = null;

        function offerUndo(message, restore, onDismiss) {
            pendingUndo = restore;
            pendingDismiss = onDismiss || null;
            undoMsg.textContent = message;
            undoBar.style.display = 'flex';
        }

        function hideUndo() {
            pendingUndo = null;
            pendingDismiss = null;
            undoBar.style.display = 'none';
        }

        $('#ppUndoBtn').addEventListener('click', async () => {
            const restore = pendingUndo;
            hideUndo();
            if (restore) await restore();
        });
        $('#ppUndoDismiss').addEventListener('click', () => {
            const dismissed = pendingDismiss;
            hideUndo();
            if (dismissed) dismissed();
        });

        // ---------------- settings ----------------

        // The hints are hidden by their class, so showing one takes 'inline'.
        function updateKeysHint() { keysHint.style.display = keysInput.checked ? 'none' : 'inline'; }
        function updateConfirmHint() { confirmHint.style.display = confirmInput.checked ? 'inline' : 'none'; }
        function updateAutoHint() { autoHint.style.display = autoInput.checked ? 'none' : 'inline'; }
        function updateEverywhereHint() { everywhereHint.style.display = everywhereInput.checked ? 'inline' : 'none'; }

        // Peek has nothing to show where nothing can be applied.
        function setPeekAvailable(available, title) {
            const peek = $('#ppPeek');
            peek.disabled = !available;
            peek.title = title;
        }

        // Own profile: Apply paints this page. Anyone else's, or a Steam item
        // preview: grab-only, and Apply sends to your profile tabs the way
        // the Points Shop does.
        function updateApplyMode() {
            if (ON_STORE) return;
            if (applyHere()) {
                $('#ppApply').title = 'Apply every slot that has URL(s) filled in';
                $('#ppClear').title = 'Remove everything you\u2019ve applied and put the page back';
                setPeekAvailable(true, 'Hold to see this page\u2019s own look (or hold P). Press O to toggle it and stay.');
                setStandingNote('mode', '');
                return;
            }
            const preview = onSteamPreview();
            $('#ppApply').title = (preview ? 'Steam preview' : 'Not your profile') +
                ', so nothing is applied here. Sends the filled slots to your profile tabs.';
            $('#ppClear').title = 'Clear everything on your profile tabs';
            setPeekAvailable(false, preview
                ? 'Nothing is applied over Steam\u2019s own preview'
                : 'Nothing is applied on someone else\u2019s profile');
            // Stays: otherwise Apply sending to other tabs is a mystery.
            setStandingNote('mode', preview ? 'Steam preview: grab only.' : 'Not your profile: grab only.');
        }

        // Applies the shared applied set when this page allows that. The
        // fields belong to the shared draft, so they're only seeded from here
        // when asked: before any draft exists, or when undoing an erase.
        async function loadApplied(writeFields) {
            const savedRaw = await store.get(STATE_KEY, '');
            if (!savedRaw) return;
            try {
                const saved = JSON.parse(savedRaw) || {};
                for (const id of Object.keys(saved)) {
                    if (!SLOT_BY_ID[id]) continue;
                    if (writeFields) writeSlotFields(id, saved[id]);
                    // The store is capture-only. Most slots fail to apply here
                    // anyway, but the mini profile "succeeds" (it paints on
                    // hover), and the stale active value then outranked every
                    // later grab in its row thumbnail.
                    if (applyHere()) applySlot(id, saved[id]);
                }
            } catch (e) {
                console.warn('[previewer] could not parse saved state', e);
            }
        }

        async function setApplyEverywhere(on, persist) {
            const before = applyHere();
            applyEverywhere = on;
            everywhereInput.checked = on;
            updateEverywhereHint();
            if (persist) await store.set(EVERYWHERE_KEY, on ? '1' : '0');
            if (applyHere() === before) return;
            // Only this page's paint changes; the shared applied set is
            // untouched, so your own profile tabs keep it either way.
            if (applyHere()) await loadApplied(false);
            else clearAll(true);
            refreshAllRows();
            updateApplyMode();
            if (applyHere()) setStatus(anyActive() ? 'Applied here too.' : 'Apply now works on this profile.', false);
        }
        onApplyModeChange = updateApplyMode;

        everywhereInput.addEventListener('change', () => setApplyEverywhere(everywhereInput.checked, true));

        keysInput.addEventListener('change', async () => {
            numberKeys = keysInput.checked;
            updateKeysHint();
            await store.set(KEYS_KEY, numberKeys ? '1' : '0');
            renderPresets();
            setStatus(numberKeys ? 'Number keys apply presets 1-9.' : 'Number-key shortcuts off.', false);
        });

        confirmInput.addEventListener('change', async () => {
            confirmDelete = confirmInput.checked;
            updateConfirmHint();
            await store.set(CONFIRM_KEY, confirmDelete ? '1' : '0');
        });

        autoInput.addEventListener('change', async () => {
            autoReapply = autoInput.checked;
            failedReapplies = 0;
            updateAutoHint();
            await store.set(AUTO_KEY, autoReapply ? '1' : '0');
            if (autoReapply && anyActive() && !allStillApplied()) reapplyActive('auto re-enabled');
        });

        document.addEventListener('keydown', (e) => {
            if (!numberKeys || panelHidden) return;
            if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
            if (isTypingTarget(e.target)) return;
            if (e.key < '1' || e.key > '9') return;
            const preset = presets[Number(e.key) - 1];
            if (!preset) return;
            e.preventDefault();
            applyPreset(preset);
        });

        // ---------------- presets ----------------

        let presets = [];
        let dragIndex = null;

        function presetValues(p) { return p.slots || {}; }

        // The preset's cover: the first slot, in SLOTS order, with anything to
        // show, so the background whenever there is one. Still and clip come
        // from that same slot: searched separately, a video background with
        // no poster got the avatar frame as its resting image.
        function presetCover(p) {
            const values = presetValues(p);
            for (const slot of SLOTS) {
                const still = valueStill(values[slot.id]);
                const clip = valueClip(values[slot.id]);
                if (still || clip) return { still, clip };
            }
            return { still: '', clip: '' };
        }

        function deriveName(p) {
            const themeValue = presetValues(p).theme;
            if (themeValue) {
                const named = themeLabel(themeValue);
                if (named) return named.slice(0, 30);
            }
            const cover = presetCover(p);
            const source = cover.still || cover.clip;
            const file = (source || '').split('/').pop().split('?')[0];
            return file ? file.slice(0, 20) : 'Preset';
        }

        function samePreset(a, b) {
            const av = presetValues(a);
            const bv = presetValues(b);
            const ids = new Set([...Object.keys(av), ...Object.keys(bv)]);
            if (!ids.size) return false;
            for (const id of ids) {
                if (!av[id] || !bv[id]) return false;
                if (!sameValue(av[id], bv[id])) return false;
            }
            return true;
        }

        function mergePreset(existing, incoming) {
            let changed = false;
            const ev = presetValues(existing);
            const iv = presetValues(incoming);
            for (const id of Object.keys(iv)) {
                if (!ev[id]) { ev[id] = iv[id]; changed = true; }
                else if (mergeValue(ev[id], iv[id])) changed = true;
            }
            existing.slots = ev;
            return changed;
        }

        async function savePresets() { await store.set(PRESETS_KEY, JSON.stringify(presets)); }

        async function applyPreset(p) {
            const values = presetValues(p);

            if (!applyHere()) {
                // applySlot can't work here, and letting it save an empty
                // active set would wipe what's applied on the profile tabs.
                for (const id of Object.keys(values)) {
                    writeSlotFields(id, values[id]);
                    await storeStage(id, values[id]);
                }
                refreshAllRows();
                setStatus('"' + p.name + '" sent to your profile tabs.', false);
                return;
            }

            let applied = 0;
            let wanted = 0;
            for (const slot of SLOTS) {
                if (!values[slot.id]) continue;
                wanted++;
                writeSlotFields(slot.id, values[slot.id]);
                if (applySlot(slot.id, values[slot.id])) applied++;
            }
            await store.set(STATE_KEY, JSON.stringify(activeSet()));
            refreshAllRows();
            // A failure has already said so; don't paint over it.
            if (applied && applied === wanted) setStatus('Applied "' + p.name + '".', false);
        }

        const thumbObserver = new IntersectionObserver((entries, obs) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const node = entry.target;
                if (node.dataset.poster) { node.poster = node.dataset.poster; delete node.dataset.poster; }
                if (node.dataset.src) { node.src = node.dataset.src; delete node.dataset.src; }
                obs.unobserve(node);
            }
        }, { root: presetList, rootMargin: '60px' });

        function placeholder(text) {
            const box = document.createElement('span');
            box.textContent = text;
            box.className = 'pp-ph';
            return box;
        }

        function buildThumb(p) {
            const thumb = document.createElement('div');
            thumb.className = 'pp-thumb';
            const { still, clip } = presetCover(p);

            if (clip) {
                // Always a <video> when there's a clip, so every animated preset
                // can preview on hover. The poster is the cheap resting state.
                const vid = document.createElement('video');
                vid.dataset.clip = clip;
                if (still) vid.dataset.poster = still;
                else vid.dataset.src = clip + '#t=0.1';
                vid.muted = true;
                vid.defaultMuted = true;
                vid.loop = true;
                vid.playsInline = true;
                vid.preload = 'metadata';
                vid.setAttribute('muted', '');
                vid.setAttribute('playsinline', '');
                vid.addEventListener('error', () => {
                    thumb.innerHTML = '';
                    thumb.appendChild(placeholder('VID'));
                });
                primeThumbVideo(vid);
                thumb.appendChild(vid);
                thumbObserver.observe(vid);
            } else if (still) {
                const img = document.createElement('img');
                img.dataset.src = still;
                img.addEventListener('error', () => {
                    thumb.innerHTML = '';
                    thumb.appendChild(placeholder('IMG'));
                });
                thumb.appendChild(img);
                thumbObserver.observe(img);
            } else {
                thumb.appendChild(placeholder('?'));
            }
            return thumb;
        }

        function clearDropMarkers() {
            for (const child of presetList.children) child.style.boxShadow = '';
        }

        // A new row lands at the bottom of a list that may already be full, so
        // a save looked like nothing happened. Bring the row into view and
        // flash it. Scrolls the list only: scrollIntoView would also scroll
        // the page, or Steam's dialog on the store.
        function revealPreset(index) {
            const row = presetList.children[index];
            if (!row) return;
            const listRect = presetList.getBoundingClientRect();
            const rowRect = row.getBoundingClientRect();
            if (rowRect.bottom > listRect.bottom) presetList.scrollTop += rowRect.bottom - listRect.bottom;
            else if (rowRect.top < listRect.top) presetList.scrollTop -= listRect.top - rowRect.top;
            if (row.animate) {
                row.animate([{ background: 'rgba(102, 192, 244, 0.35)' }, { background: 'transparent' }],
                    { duration: 1200, easing: 'ease-out' });
            }
        }

        // A preset counts as applied when every slot it holds is what's
        // applied now; other slots may hold anything.
        function presetIsApplied(p) {
            const values = presetValues(p);
            const ids = Object.keys(values);
            return ids.length > 0 &&
                ids.every(id => slotState[id] && sameValue(slotState[id].active, values[id]));
        }

        function markAppliedPresets() {
            for (const row of presetList.children) {
                const p = presets[Number(row.dataset.presetIndex)];
                row.classList.toggle('pp-applied', !!p && presetIsApplied(p));
            }
        }
        onSlotsChanged = markAppliedPresets;

        function renderPresets() {
            thumbObserver.disconnect();
            presetList.innerHTML = '';
            $('#ppPresetCount').textContent = presets.length ? String(presets.length) : '';
            if (!presets.length) {
                const empty = document.createElement('div');
                empty.className = 'pp-empty';
                empty.textContent = 'No presets yet \u2014 Grab or paste URLs, then Save.';
                presetList.appendChild(empty);
                return;
            }

            presets.forEach((p, index) => {
                const row = document.createElement('div');
                row.className = 'pp-prow';
                row.dataset.presetIndex = String(index);

                const slotCount = Object.keys(presetValues(p)).length;
                const applyHint = (numberKeys && index < 9)
                    ? 'Click to apply or press ' + (index + 1)
                    : 'Click to apply';
                row.title = p.name + ' (' + slotCount + ' item' + (slotCount === 1 ? '' : 's') + ')\n' +
                    applyHint + ' \u00b7 double-click the name to rename';

                // Badges are shortcut hints, so they stop at 9. Rows past that
                // keep an empty one, or their thumbnails sit out of line.
                if (numberKeys) {
                    const badge = document.createElement('span');
                    badge.textContent = index < 9 ? String(index + 1) : '';
                    badge.className = 'pp-kbd';
                    row.appendChild(badge);
                }

                const thumb = buildThumb(p);
                const label = document.createElement('div');
                label.className = 'pp-pname';
                label.textContent = p.name;

                const tag = document.createElement('span');
                tag.className = 'pp-tag';
                tag.textContent = 'applied';

                const del = document.createElement('span');
                del.textContent = '\u00d7';
                del.title = 'Delete preset';
                del.dataset.presetdel = '';
                // Full row height at the right edge, like the slot rows' clear:
                // a near miss here lands on the row and applies the preset.
                del.className = 'pp-x';

                row.appendChild(thumb);
                row.appendChild(label);
                row.appendChild(tag);
                row.appendChild(del);

                function beginRename() {
                    if (label.querySelector('input')) return;
                    row.draggable = false;
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.value = p.name;
                    input.className = 'pp-rename';
                    label.textContent = '';
                    label.appendChild(input);
                    input.focus();
                    input.select();

                    let settled = false;
                    async function finish(save) {
                        if (settled) return;
                        settled = true;
                        row.draggable = true;
                        if (save) {
                            const next = input.value.trim().slice(0, 60) || deriveName(p);
                            if (next !== p.name) {
                                const previous = p.name;
                                p.name = next;
                                await savePresets();
                                setStatus('Renamed "' + previous + '" to "' + next + '".', false);
                            }
                        }
                        renderPresets();
                    }

                    ['click', 'dblclick', 'mousedown'].forEach(evt =>
                        input.addEventListener(evt, e => e.stopPropagation()));
                    input.addEventListener('keydown', (e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
                        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
                    });
                    input.addEventListener('blur', () => finish(true));
                }

                let nameClickTimer = null;
                label.addEventListener('click', (e) => {
                    e.stopPropagation();
                    clearTimeout(nameClickTimer);
                    nameClickTimer = setTimeout(() => applyPreset(p), 200);
                });
                label.addEventListener('dblclick', (e) => {
                    e.stopPropagation();
                    clearTimeout(nameClickTimer);
                    beginRename();
                });

                row.addEventListener('mouseenter', () => {
                    const v = thumb.querySelector('video');
                    if (!v) return;
                    if (!v.getAttribute('src') && v.dataset.clip) {
                        v.src = v.dataset.clip;
                        delete v.dataset.clip;
                    }
                    const pr = v.play();
                    if (pr && pr.catch) pr.catch(() => {});
                });
                row.addEventListener('mouseleave', () => {
                    const v = thumb.querySelector('video');
                    if (!v || !v.getAttribute('src')) return;
                    v.pause();
                    try { v.currentTime = 0; } catch (e) {}
                });

                row.draggable = true;
                row.addEventListener('dragstart', (e) => {
                    dragIndex = index;
                    row.style.opacity = '0.4';
                    if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = 'move';
                        try { e.dataTransfer.setData('text/plain', String(index)); } catch (err) {}
                    }
                });
                row.addEventListener('dragend', () => {
                    dragIndex = null;
                    row.style.opacity = '';
                    clearDropMarkers();
                });
                row.addEventListener('dragover', (e) => {
                    if (dragIndex === null) return;
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                    const rect = row.getBoundingClientRect();
                    const below = e.clientY > rect.top + rect.height / 2;
                    clearDropMarkers();
                    row.style.boxShadow = below ? 'inset 0 -2px 0 #66c0f4' : 'inset 0 2px 0 #66c0f4';
                });
                row.addEventListener('dragleave', () => { row.style.boxShadow = ''; });
                row.addEventListener('drop', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragIndex === null) return;
                    const rect = row.getBoundingClientRect();
                    const below = e.clientY > rect.top + rect.height / 2;
                    let target = index + (below ? 1 : 0);
                    const from = dragIndex;
                    dragIndex = null;
                    if (from === target || from === target - 1) { clearDropMarkers(); return; }
                    const [moved] = presets.splice(from, 1);
                    if (from < target) target--;
                    presets.splice(target, 0, moved);
                    await savePresets();
                    renderPresets();
                });

                row.addEventListener('click', () => { applyPreset(p); });
                del.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (confirmDelete && !window.confirm('Delete preset "' + p.name + '"?')) return;
                    const [removed] = presets.splice(index, 1);
                    await savePresets();
                    renderPresets();
                    offerUndo('Deleted "' + removed.name + '".', async () => {
                        const at = Math.min(index, presets.length);
                        presets.splice(at, 0, removed);
                        await savePresets();
                        renderPresets();
                        revealPreset(at);
                        setStatus('Restored "' + removed.name + '".', false);
                    });
                });

                presetList.appendChild(row);
            });
            markAppliedPresets();
        }

        $('#ppPresetSave').addEventListener('click', async () => {
            // Fields first; fall back to what's applied, so clearing the inputs
            // after applying doesn't lose what you're looking at.
            let slots = readAllFields();
            let source = 'fields';
            if (!Object.keys(slots).length) {
                slots = activeSet();
                source = 'applied';
            }
            if (!Object.keys(slots).length) {
                setStatus('Nothing to save \u2014 press Grab, paste URLs, or apply something first.', true);
                return;
            }

            // Duplicates are allowed on purpose: saving the same look twice
            // under two names is a legitimate thing to want, and refusing
            // read as the Save button being broken. Import still dedupes.
            const candidate = { slots };
            candidate.name = presetNameInput.value.trim().slice(0, 60) || deriveName(candidate);
            candidate.id = newPresetId();
            presets.push(candidate);
            await savePresets();
            presetNameInput.value = '';
            renderPresets();
            revealPreset(presets.length - 1);
            // The count rather than a position: past 9, or with number keys
            // off, there's no number on screen for a position to refer to.
            setStatus('Saved "' + candidate.name + '" (' + presets.length + ' preset' +
                (presets.length === 1 ? '' : 's') + ', from ' + source + ').', false);
        });

        // ---------------- export / import ----------------

        function newPresetId() { return Date.now() + Math.floor(Math.random() * 1000); }

        function sanitizeUrl(value) {
            if (typeof value !== 'string') return '';
            const trimmed = normalizeUrl(value);
            return /^https?:\/\//i.test(trimmed) ? trimmed : '';
        }

        // Presets grabbed before 1.43 can hold Steam's broken
        // ".../items/<appid>/undefined" sources. Drop them on the way in.
        function sanitizeMediaUrl(value) {
            const url = sanitizeUrl(value);
            return (ITEM_ASSET.test(url) && !ITEM_FILE.test(url)) ? '' : url;
        }

        function sanitizeValue(raw) {
            if (!raw || typeof raw !== 'object') return null;
            const kind = raw.kind || raw.mode;      // 'mode' is the v1 spelling
            if (kind === 'image') {
                const url = sanitizeMediaUrl(raw.url);
                if (!url) return null;
                const tile = cleanTile(raw.tile);
                return tile ? { kind: 'image', url, tile } : { kind: 'image', url };
            }
            if (kind === 'video') {
                const mp4 = sanitizeMediaUrl(raw.mp4);
                const webm = sanitizeMediaUrl(raw.webm);
                if (!mp4 && !webm) return null;
                return { kind: 'video', mp4, webm, poster: sanitizeMediaUrl(raw.poster) };
            }
            // Missing this branch dropped every theme on import, so the
            // imported copy of a five-slot preset had four and never matched
            // the original: a duplicate, minus its theme. Values go into
            // style.setProperty, so only known variable names are kept.
            if (kind === 'theme') {
                const cls = typeof raw.bodyClass === 'string' ? raw.bodyClass.trim() : '';
                const bodyClass = /^[A-Za-z0-9_]*Theme$/.test(cls) ? cls : '';
                const vars = {};
                if (raw.vars && typeof raw.vars === 'object') {
                    for (const name of THEME_VARS) {
                        if (typeof raw.vars[name] === 'string') vars[name] = raw.vars[name].slice(0, 200);
                    }
                }
                if (!bodyClass && !Object.keys(vars).length) return null;
                const appid = /^\d+$/.test(raw.appid || '') ? raw.appid : '';
                const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 60) : '';
                return {
                    kind: 'theme', bodyClass, appid, vars,
                    thumb: sanitizeUrl(raw.thumb),
                    label: label || prettyThemeName(bodyClass, appid, vars),
                };
            }
            return null;
        }

        // Accepts this app's format and the old background-swapper export,
        // where a preset WAS a single background value. That file is the only
        // bridge between the two apps' separate storage.
        function sanitizePreset(raw) {
            if (!raw || typeof raw !== 'object') return null;
            const name = (typeof raw.name === 'string' && raw.name.trim())
                ? raw.name.trim().slice(0, 60) : '';

            const slots = {};
            if (raw.slots && typeof raw.slots === 'object') {
                for (const id of Object.keys(raw.slots)) {
                    if (!SLOT_BY_ID[id]) continue;
                    const value = sanitizeValue(raw.slots[id]);
                    if (value) slots[id] = value;
                }
            } else {
                const legacy = sanitizeValue(raw);
                if (legacy) slots.background = legacy;
            }

            if (!Object.keys(slots).length) return null;
            const preset = { slots };
            preset.name = name || deriveName(preset);
            preset.id = newPresetId();
            return preset;
        }

        $('#ppExport').addEventListener('click', async () => {
            if (!presets.length) { setStatus('There are no presets to export.', true); return; }
            const payload = JSON.stringify({
                // Format tag, not a name: kept as-is so old and new exports match.
                app: 'steam-profile-previewer',
                formatVersion: 2,
                exported: new Date().toISOString(),
                presets,
            }, null, 2);

            let url = '';
            try {
                const blob = new Blob([payload], { type: 'application/json' });
                url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'steam-profile-presets-' + new Date().toISOString().slice(0, 10) + '.json';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setStatus('Exported ' + presets.length + ' presets.', false);
                setTimeout(() => URL.revokeObjectURL(url), 10000);
            } catch (e) {
                if (url) URL.revokeObjectURL(url);
                try {
                    await writeClipboard(payload);
                    setStatus('Download blocked \u2014 presets copied to the clipboard instead.', true);
                } catch (e2) {
                    setStatus('Couldn\u2019t download or copy \u2014 select the text below and save it as .json.', true);
                    showTextFallback('Your presets \u2014 copy this and save it as a .json file:', payload);
                }
            }
        });

        $('#ppImport').addEventListener('click', () => importFile.click());

        importFile.addEventListener('change', async () => {
            const file = importFile.files && importFile.files[0];
            if (!file) return;
            try {
                const data = JSON.parse(await file.text());
                const list = Array.isArray(data)
                    ? data
                    : (data && Array.isArray(data.presets) ? data.presets : null);
                if (!list) { setStatus('That file doesn\u2019t look like a preset export.', true); return; }

                const backup = presets.map(item => JSON.parse(JSON.stringify(item)));
                let added = 0, duplicate = 0, invalid = 0, filled = 0;
                const nameConflicts = [];

                for (const raw of list) {
                    const p = sanitizePreset(raw);
                    if (!p) { invalid++; continue; }
                    const dupe = presets.find(existing => samePreset(existing, p));
                    if (dupe) {
                        duplicate++;
                        if (mergePreset(dupe, p)) filled++;
                        const importedName = typeof raw.name === 'string' ? raw.name.trim() : '';
                        if (importedName && importedName !== dupe.name) {
                            nameConflicts.push({ preset: dupe, name: importedName.slice(0, 60) });
                        }
                        continue;
                    }
                    presets.push(p);
                    added++;
                }

                let renamed = 0;
                if (nameConflicts.length) {
                    const useImported = window.confirm(
                        nameConflicts.length + ' imported preset' + (nameConflicts.length === 1 ? '' : 's') +
                        ' match what you already have but use different names.\n\n' +
                        'OK \u2014 use the imported names\nCancel \u2014 keep your current names'
                    );
                    if (useImported) {
                        for (const conflict of nameConflicts) conflict.preset.name = conflict.name;
                        renamed = nameConflicts.length;
                    }
                }

                if (!added && !filled && !renamed) {
                    setStatus('Nothing to import \u2014 ' + duplicate + ' already saved, ' + invalid + ' unusable.', true);
                    return;
                }

                await savePresets();
                renderPresets();

                const parts = [];
                if (added) parts.push('added ' + added);
                if (filled) parts.push('completed ' + filled);
                if (renamed) parts.push('renamed ' + renamed);
                const extras = [];
                if (duplicate) extras.push(duplicate + ' already saved');
                if (invalid) extras.push(invalid + ' unusable');
                offerUndo('Imported: ' + parts.join(', ') + (extras.length ? ' (' + extras.join(', ') + ').' : '.'),
                    async () => {
                        presets = backup;
                        await savePresets();
                        renderPresets();
                        setStatus('Import undone.', false);
                    });
            } catch (e) {
                console.warn('[previewer] import failed', e);
                setStatus('Could not read that file \u2014 is it a valid .json export?', true);
            } finally {
                importFile.value = '';
            }
        });

        $('#ppDeleteAll').addEventListener('click', async () => {
            if (!presets.length) { setStatus('There are no presets to delete.', true); return; }
            if (!window.confirm('Delete all ' + presets.length + ' presets?')) return;
            const backup = presets.slice();
            presets = [];
            await savePresets();
            renderPresets();
            offerUndo('Deleted all ' + backup.length + ' presets.', async () => {
                presets = backup;
                await savePresets();
                renderPresets();
                setStatus('Restored ' + backup.length + ' presets.', false);
            });
        });

        $('#ppReset').addEventListener('click', async () => {
            if (!window.confirm('Reset settings to defaults?\n\nYour saved presets are kept.')) return;
            autoReapply = true; autoInput.checked = true; updateAutoHint();
            confirmDelete = false; confirmInput.checked = false; updateConfirmHint();
            numberKeys = true; keysInput.checked = true; updateKeysHint();
            failedReapplies = 0;
            await store.set(AUTO_KEY, '1');
            await store.set(CONFIRM_KEY, '0');
            await store.set(KEYS_KEY, '1');
            await setApplyEverywhere(false, true);

            // What's expanded stays: Reset is pressed from inside Advanced.
            uiState = { left: null, top: null, collapsed: false, open: uiState.open };
            panel.style.left = 'auto';
            panel.style.right = '10px';
            panel.style.top = '10px';
            applyCollapsed();
            await saveUiState();
            renderPresets();
            setStatus('Settings reset to defaults.', false);
        });

        // compact: one line, for the issue link, where every indent costs
        // three characters once URL-encoded.
        function profileDiagnostics(compact) {
            const report = {
                url: location.href,
                viewport: { w: window.innerWidth, h: window.innerHeight },
                bodyClass: document.body.className,
                snapshot: pageSnapshot,    // the theme is in here too
                applied: activeSet(),
                ownProfile: ownership.owns,
                ownProfileVia: ownership.via || '(undecided)',
                steamPreview: onSteamPreview(),
                applyEverywhere,
                slots: {},
            };
            for (const slot of SLOTS) {
                const state = slotState[slot.id];
                const entry = { hasOriginal: !!state.original, active: state.active };
                if (state.targetEl) {
                    const cs = window.getComputedStyle(state.targetEl);
                    const rect = state.targetEl.getBoundingClientRect();
                    entry.target = {
                        className: state.targetEl.className,
                        backgroundSize: cs.backgroundSize,
                        backgroundPosition: cs.backgroundPosition,
                        backgroundAttachment: cs.backgroundAttachment,
                        rect: { width: Math.round(rect.width), height: Math.round(rect.height),
                                top: Math.round(rect.top), left: Math.round(rect.left) },
                    };
                }
                if (slot.wrapperId) {
                    const wrapper = document.getElementById(slot.wrapperId);
                    if (wrapper) {
                        const ws = window.getComputedStyle(wrapper);
                        const wr = wrapper.getBoundingClientRect();
                        const v = wrapper.querySelector('video');
                        entry.ourBox = {
                            position: ws.position, top: ws.top, left: ws.left,
                            width: ws.width, height: ws.height, zIndex: ws.zIndex,
                            rect: { width: Math.round(wr.width), height: Math.round(wr.height),
                                    top: Math.round(wr.top), left: Math.round(wr.left) },
                            intrinsic: v ? (v.videoWidth + 'x' + v.videoHeight) : null,
                            objectFit: v ? window.getComputedStyle(v).objectFit : null,
                        };
                    }
                }
                report.slots[slot.id] = entry;
            }
            return compact ? JSON.stringify(report) : JSON.stringify(report, null, 2);
        }

        // ---------------- report a problem ----------------
        //
        // The no-telemetry substitute for knowing when Steam changes its
        // markup. Nothing is sent: it opens GitHub's new-issue form with the
        // details filled in, and the user reads, edits and submits it (or
        // doesn't). Personal details are scrubbed before they reach the form.

        const ISSUES_URL = 'https://github.com/brunosuzano/try-on-for-steam-profiles/issues/new';
        // GitHub refuses a new-issue link much past 8 KB; leave headroom.
        const MAX_ISSUE_URL = 7000;

        function scrubPersonal(text) {
            let out = String(text)
                .replace(/(steamcommunity\.com\/)(id|profiles)\/[^\/?#\s"'<>]+/gi, '$1$2/[profile]')
                .replace(/\b7656119\d{10}\b/g, '[steamid]')
                // Uploaded avatars identify the person; shop avatars live
                // under /items/ and are just catalogue items.
                .replace(/https?:\/\/avatars\.[a-z.]*steamstatic\.com\/[^\s"'<>)]+/gi, '[uploaded avatar]')
                .replace(/https?:\/\/[^\s"'<>)]*\/images\/avatars\/[^\s"'<>)]+/gi, '[uploaded avatar]');
            // Safety net: any exact copy of the viewer's or owner's identifiers.
            const viewer = viewerInfo();
            const owner = /\bpersonaname"\s*:\s*"([^"]{2,64})"/.exec(inlineScriptText());
            const known = [
                [viewer.account_name, '[login]'], [viewer.steamid, '[steamid]'],
                [viewer.accountid, '[accountid]'], [owner && owner[1], '[name]'],
            ];
            for (const [value, label] of known) {
                if (value && String(value).length >= 3) out = out.split(String(value)).join(label);
            }
            return out;
        }

        function pageKind() {
            if (ON_STORE) return 'Points Shop';
            if (onSteamPreview()) return 'Steam item preview';
            if (ownership.owns === true) return 'own profile';
            if (ownership.owns === false) return 'someone else\u2019s profile';
            return 'profile (ownership undecided)';
        }

        function runningAs() {
            if (typeof GM_info !== 'undefined' && GM_info) {
                return 'userscript (' + ((GM_info.scriptHandler || 'userscript manager') + ' ' +
                    (GM_info.version || '')).trim() + ')';
            }
            return HAS_EXTENSION_RUNTIME ? 'browser extension' : 'unknown';
        }

        function browserName() {
            const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
            const real = brands.find(b => !/not.?a.?brand|chromium/i.test(b.brand)) ||
                brands.find(b => /chromium/i.test(b.brand));
            if (real) return real.brand + ' ' + real.version;
            const m = /(Firefox|Edg|OPR|Chrome|Safari)\/(\d+)/.exec(navigator.userAgent);
            return m ? m[1].replace('Edg', 'Edge').replace('OPR', 'Opera') + ' ' + m[2] : 'unknown';
        }

        // Slots found through strategies report which one matched. The theme
        // (read off <body>) and the mini profile (fetched on Grab) have none,
        // so they report what the page snapshot holds instead.
        function detectionOf(slot) {
            if (strategyHits[slot.id]) return strategyHits[slot.id];
            if (pageSnapshot[slot.id] && pageSnapshot[slot.id].value) return 'found';
            return slot.volatile ? 'loads on Grab' : 'nothing found';
        }

        function issueUrl(title, body) {
            return ISSUES_URL + '?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body);
        }

        $('#ppReport').addEventListener('click', async () => {
            const applied = activeSet();
            const detection = ON_STORE
                ? 'store preview detected as: ' + ((storePreviewValue() || {}).slotId || 'nothing')
                : SLOTS.map(s => s.label + ': ' + detectionOf(s)).join('; ');
            const details = [
                '- Version: ' + SCRIPT_VERSION + ', running as ' + runningAs(),
                '- Browser: ' + browserName(),
                // The whole URL is scrubbed, then cut to the path: the
                // profile pattern needs the host in front of /id/.
                '- Page: ' + pageKind() + ', `' + scrubPersonal(location.origin + location.pathname)
                    .slice(location.origin.length) + '`',
                '- Detection: ' + detection,
                '- Applied: ' + (Object.keys(applied).map(id =>
                    SLOT_BY_ID[id].label + ' (' + applied[id].kind + ')').join(', ') || 'nothing'),
            ].join('\n');
            const diagnostics = scrubPersonal(ON_STORE ? storeDiagnostics(true) : profileDiagnostics(true));

            // The user's part comes first and looks like a form field: a
            // heading, a line to write over, and room below. An HTML comment
            // used to carry the prompt, but GitHub hides those in Preview.
            const intro = '## What went wrong?\n\n' +
                '**Write here, replacing this line:** what you did, what you expected, and what happened' +
                ' instead. Screenshots help: drag them into this box.' + '\n'.repeat(12) +
                '---\n\n' +
                '## Details\n\n' +
                '_Filled in by the Try-On panel, with personal details removed. Nothing to write below;' +
                ' check it and edit anything you\u2019d rather not share._\n\n' +
                details + '\n\n';
            const fenced = '<details><summary>Diagnostics</summary>\n\n```\n' + diagnostics + '\n```\n</details>\n';
            const title = 'Problem on ' + pageKind() + ' (' + SCRIPT_VERSION + ')';

            // Three outcomes: everything fits in the link; it doesn't, and the
            // diagnostics go to the clipboard; or the clipboard is blocked
            // too, and they're shown below the panel to copy by hand.
            let url = issueUrl(title, intro + fenced);
            let leftOver = '';    // diagnostics that didn't make it into the form
            let copied = false;
            if (url.length > MAX_ISSUE_URL) {
                // Copied before opening, while this page still has focus.
                try { await writeClipboard(diagnostics); copied = true; } catch (e) { copied = false; }
                if (!copied) leftOver = diagnostics;
                url = issueUrl(title, intro + '<details><summary>Diagnostics</summary>\n\n```\n' +
                    'Too long for the link. Paste them over this line.\n```\n</details>\n');
            }

            // Not 'noopener': with it, window.open returns null even when the
            // tab opens, so a blocked popup couldn't be told apart. Cutting
            // the opener link by hand does the same job.
            const win = window.open(url, '_blank');
            if (win) {
                try { win.opener = null; } catch (e) {}
            } else {
                showTextFallback('The browser blocked the new tab. Open this link to report the problem:',
                    url + (leftOver ? '\n\nThen paste these diagnostics into the issue:\n\n' + leftOver : ''));
                setStatus('Couldn\u2019t open GitHub: the browser blocked the new tab. The link is below.', true);
                return;
            }
            if (leftOver) {
                showTextFallback('The diagnostics didn\u2019t fit in the link. Copy them into the issue:', leftOver);
                setStatus('Opened a GitHub issue to fill in. Copy the diagnostics below into it.', true);
                return;
            }
            setStatus(copied
                ? 'Opened a GitHub issue to fill in. The diagnostics are on your clipboard: paste them in.'
                : 'Opened a GitHub issue to fill in. Nothing is sent until you submit it there.', false);
        });

        $('#ppDiag').addEventListener('click', async () => {
            const text = profileDiagnostics();
            console.log('[previewer] diagnostics\n' + text);
            try {
                await writeClipboard(text);
                setStatus('Sizing diagnostics copied.', false);
            } catch (e) {
                setStatus('Clipboard blocked \u2014 the diagnostics are below.', true);
                showTextFallback('Sizing diagnostics:', text);
            }
        });

        // ---------------- erase everything ----------------

        let nukeArmed = false;
        let nukeTimer = null;

        function blastRadius() {
            const bits = [presets.length + ' preset' + (presets.length === 1 ? '' : 's')];
            if (anyActive()) bits.push('what\u2019s applied');
            bits.push('settings');
            return bits.join(', ');
        }

        function disarmNuke() {
            nukeArmed = false;
            clearTimeout(nukeTimer);
            nukeBtn.textContent = 'Erase everything';
            nukeBtn.classList.remove('pp-armed');
        }

        async function restoreFromBackup() {
            let backup;
            try {
                const raw = await store.get(BACKUP_KEY, '');
                backup = raw ? JSON.parse(raw) : null;
            } catch (e) { backup = null; }
            if (!backup) { setStatus('The backup is no longer available.', true); return; }

            presets = Array.isArray(backup.presets) ? backup.presets : [];
            await savePresets();

            const settings = backup.settings || {};
            autoReapply = settings.auto !== false;
            confirmDelete = settings.confirm === true;
            numberKeys = settings.keys !== false;
            autoInput.checked = autoReapply;
            confirmInput.checked = confirmDelete;
            keysInput.checked = numberKeys;
            updateAutoHint(); updateConfirmHint(); updateKeysHint();
            await store.set(AUTO_KEY, autoReapply ? '1' : '0');
            await store.set(CONFIRM_KEY, confirmDelete ? '1' : '0');
            await store.set(KEYS_KEY, numberKeys ? '1' : '0');
            await setApplyEverywhere(settings.everywhere === true, true);

            uiState = Object.assign({ left: null, top: null, collapsed: false }, backup.ui || {});
            applyPosition();
            applyCollapsed();
            await saveUiState();

            renderPresets();

            if (backup.applied && Object.keys(backup.applied).length) {
                await store.set(STATE_KEY, JSON.stringify(backup.applied));
                for (const id of Object.keys(backup.applied)) {
                    writeSlotFields(id, backup.applied[id]);
                    if (applyHere()) applySlot(id, backup.applied[id]);
                }
            }
            // The fields as they were, unapplied grabs included.
            for (const id of Object.keys(backup.fields || {})) {
                if (SLOT_BY_ID[id] && backup.fields[id]) writeSlotFields(id, backup.fields[id]);
            }
            refreshAllRows();

            await store.set(BACKUP_KEY, '');
            setStatus('Everything restored.', false);
        }

        async function eraseEverything() {
            const fields = {};
            for (const slot of SLOTS) fields[slot.id] = readSlotFields(slot.id);
            const backup = {
                ts: Date.now(),
                presets,
                settings: { auto: autoReapply, confirm: confirmDelete, keys: numberKeys, everywhere: applyEverywhere },
                ui: uiState,
                applied: activeSet(),
                fields,
            };
            const erased = blastRadius();
            await store.set(BACKUP_KEY, JSON.stringify(backup));

            presets = [];
            await savePresets();
            clearAll(true);
            for (const slot of SLOTS) clearSlotFields(slot.id);
            await store.set(STATE_KEY, '');

            autoReapply = true; confirmDelete = false; numberKeys = true;
            autoInput.checked = true; confirmInput.checked = false; keysInput.checked = true;
            updateAutoHint(); updateConfirmHint(); updateKeysHint();
            await store.set(AUTO_KEY, '1');
            await store.set(CONFIRM_KEY, '0');
            await store.set(KEYS_KEY, '1');
            await setApplyEverywhere(false, true);

            uiState = { left: null, top: null, collapsed: false };
            panel.style.left = 'auto';
            panel.style.right = '10px';
            panel.style.top = '10px';
            applyCollapsed();
            applyOpenState();
            await saveUiState();

            renderPresets();
            refreshAllRows();
            offerUndo('Erased: ' + erased + '.', restoreFromBackup, () => { store.set(BACKUP_KEY, ''); });
        }

        nukeBtn.addEventListener('click', async () => {
            if (!nukeArmed) {
                nukeArmed = true;
                nukeBtn.textContent = 'Click again to erase ' + blastRadius();
                nukeBtn.classList.add('pp-armed');
                setStatus('Export first if you want a copy \u2014 this clears presets and settings.', true);
                // The warning is red so it stays up; take it down with the arming.
                nukeTimer = setTimeout(() => { disarmNuke(); setStatus('', false); }, 3000);
                return;
            }
            disarmNuke();
            await eraseEverything();
        });

        // ---------------- load saved state ----------------

        try {
            const presetsRaw = await store.get(PRESETS_KEY, '');
            if (presetsRaw) presets = JSON.parse(presetsRaw) || [];
        } catch (e) {
            console.warn('[previewer] could not parse saved presets', e);
            presets = [];
        }
        renderPresets();

        try {
            const namesRaw = await store.get(APP_NAMES_KEY, '');
            if (namesRaw) appNames = JSON.parse(namesRaw) || {};
        } catch (e) {
            appNames = {};
        }

        numberKeys = (await store.get(KEYS_KEY, '1')) !== '0';
        keysInput.checked = numberKeys;
        updateKeysHint();

        confirmDelete = (await store.get(CONFIRM_KEY, '0')) === '1';
        confirmInput.checked = confirmDelete;
        updateConfirmHint();

        autoReapply = (await store.get(AUTO_KEY, '1')) !== '0';
        autoInput.checked = autoReapply;
        updateAutoHint();

        try {
            const uiRaw = await store.get(UI_KEY, '');
            if (uiRaw) uiState = Object.assign(uiState, JSON.parse(uiRaw) || {});
        } catch (e) {
            console.warn('[previewer] could not parse saved panel state', e);
        }
        applyPosition();
        applyCollapsed();
        applyOpenState();
        window.addEventListener('resize', applyPosition);

        // Another tab expanded a row, collapsed the panel or moved it: follow.
        store.subscribe(UI_KEY, (raw) => {
            try {
                uiState = Object.assign({ left: null, top: null, collapsed: false }, JSON.parse(raw || '{}') || {});
            } catch (e) {
                console.warn('[previewer] could not parse panel state from another tab', e);
                return;
            }
            placePanel();
            applyCollapsed();
            applyOpenState();
        });

        applyEverywhere = (await store.get(EVERYWHERE_KEY, '0')) === '1';
        everywhereInput.checked = applyEverywhere;
        updateEverywhereHint();
        if (!ON_STORE) await resolveOwnership();

        // No draft yet means the first run since drafts were shared, so seed
        // the fields from what's applied, as they always used to be.
        const draftRaw = await store.get(DRAFT_KEY, '');
        await loadApplied(!draftRaw);
        if (draftRaw) showDraft(draftRaw);
        refreshAllRows();

        // ---------------- cross-tab sync ----------------

        store.subscribe(STATE_KEY, (raw) => {
            if (peeking) peekEnd();
            let saved = {};
            try { saved = raw ? (JSON.parse(raw) || {}) : {}; } catch (e) { return; }

            // Only what's applied, never the fields: those follow the shared
            // draft. Writing them here too let an apply in one tab wipe an
            // unapplied grab sitting in another tab's fields.
            if (!applyHere()) return;

            const current = activeSet();
            const ids = new Set([...Object.keys(current), ...Object.keys(saved)]);
            let changed = false;
            for (const id of ids) {
                if (!SLOT_BY_ID[id]) continue;
                if (!saved[id]) {
                    if (current[id]) { clearSlot(id, true); changed = true; }
                    continue;
                }
                if (current[id] && sameValue(current[id], saved[id])) continue;
                applySlot(id, saved[id]);
                changed = true;
            }
            if (changed) {
                failedReapplies = 0;
                refreshAllRows();
                setStatus('Updated from another tab.', false);
            }
        });

        store.subscribe(PRESETS_KEY, (raw) => {
            try {
                presets = raw ? (JSON.parse(raw) || []) : [];
                renderPresets();
            } catch (e) {
                console.warn('[previewer] could not parse presets from another tab', e);
            }
        });

        store.subscribe(KEYS_KEY, (raw) => {
            numberKeys = raw !== '0';
            keysInput.checked = numberKeys;
            updateKeysHint();
            renderPresets();
        });
        store.subscribe(CONFIRM_KEY, (raw) => {
            confirmDelete = raw === '1';
            confirmInput.checked = confirmDelete;
            updateConfirmHint();
        });
        store.subscribe(AUTO_KEY, (raw) => {
            autoReapply = raw !== '0';
            autoInput.checked = autoReapply;
            updateAutoHint();
        });
        store.subscribe(EVERYWHERE_KEY, (raw) => { setApplyEverywhere(raw === '1', false); });
        store.subscribe(DRAFT_KEY, showDraft);

        // Hidden turns the panel and its keys off (the button says "off"),
        // but leaves the try-on painted, as closing a tab would: Clear is
        // what removes it. A peek in progress ends, or a latched one would
        // be stuck with no key left to undo it. Shared by every tab.
        function applyHidden() {
            panel.style.display = panelHidden ? 'none' : '';
            if (panelHidden && peeking) peekEnd();
            reportPanelHidden(panelHidden);
        }
        onToolbarClick(async () => {
            panelHidden = !panelHidden;
            applyHidden();
            await store.set(HIDDEN_KEY, panelHidden ? '1' : '0');
            return panelHidden;
        });
        store.subscribe(HIDDEN_KEY, (raw) => { panelHidden = raw === '1'; applyHidden(); });
        if (panelHidden) reportPanelHidden(true);

        // A fresh backup means an erase probably just happened and the page
        // has since reloaded — keep undo reachable.
        try {
            const backupRaw = await store.get(BACKUP_KEY, '');
            if (backupRaw) {
                const backup = JSON.parse(backupRaw);
                if (backup && backup.ts && Date.now() - backup.ts < 10 * 60 * 1000) {
                    offerUndo('Everything was erased.', restoreFromBackup, () => { store.set(BACKUP_KEY, ''); });
                } else {
                    await store.set(BACKUP_KEY, '');
                }
            }
        } catch (e) {
            console.warn('[previewer] could not read erase backup', e);
        }

        if (ON_STORE) {
            // Nothing here to apply to, so don't offer to.
            $('#ppGrab').textContent = 'Grab previewed item';
            $('#ppGrab').title = 'Grab whatever item preview is open (or press G)';
            $('#ppApply').title = 'Send the filled slots to your profile tabs';
            $('#ppClear').title = 'Clear everything, here and on your profile tabs';

            // There's no profile here to peek at.
            setPeekAvailable(false, 'Only available on a profile page');

            watchStorePreviews();
        } else {
            updateApplyMode();
            watchForClobber();
            watchForNavigation();
            watchMiniProfile();
        }
    }

    function init() {
        createPanel().catch(e => console.error('[previewer] panel failed', e));
    }

    // @run-at document-start means this runs before Steam's scripts — which is
    // the whole point — but also before <body> exists, so booting waits.
    if (ON_STORE) guardPanelClicks();

    function boot() {
        if (ON_STORE || document.querySelector('.no_header') || document.querySelector('.profile_header_bg')) {
            init();
            return;
        }
        const observer = new MutationObserver((mutations, obs) => {
            if (document.querySelector('.no_header') || document.querySelector('.profile_header_bg')) {
                init();
                obs.disconnect();
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();