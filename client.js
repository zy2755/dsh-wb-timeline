/* dsh-wb-timeline — WorkBuddy-style "question ruler" navigator for DeepSeek Harness (desktop).
 *
 * BROWSER HALF — COLD-START-PROOF DESIGN (v5):
 *   The old versions created the DOM inside apply(ctx). On a cold start dsh either
 *   never called apply(), or called it on a *second* factory evaluation that an
 *   idempotency guard had turned into an empty module — so nothing rendered.
 *   ("Retry page sync" re-evaluated once with a live apply, which is why it worked.)
 *
 *   v5 FIX: the DOM + self-driven timer are created at FACTORY EVALUATION TIME,
 *   the instant this script loads — no dependency on apply(), slots, HMR or ctx.
 *   apply() now only hands over ctx as an OPTIONAL richer data source.
 *   Questions come from ctx.sessions when available, and ALWAYS fall back to
 *   reading the rendered conversation DOM directly, so the ruler works even if
 *   apply() is never invoked at all.
 *
 *   No ctx.locale.register/bind/subscribe, no ctx.effect — those were the exact
 *   calls that threw ("already has locale en", "root.close is not a function")
 *   and aborted cold start. Local dictionaries only.
 *
 * v6 (visual parity with WorkBuddy's conversation-history-navigation):
 *   - single item list: each item is a tick when collapsed and a text row when
 *     expanded; the panel literally grows out of the tick strip via clip-path
 *     (0.543s cubic-bezier(.16,1,.3,1) open, 0.343s cubic-bezier(.45,0,.3,1) close)
 *   - geometry copied from WorkBuddy: compact pitch 14px, row pitch 28px,
 *     row height 26px + 2px gap, panel max height 400px, width 96..320px,
 *     collapsed hit strip 40px wide centered on the compact cluster
 *   - no title, no numeric prefix, right-aligned labels, neutral palette,
 *     hover = label slides right 8px + indicator grows to 16px and brightens,
 *     active = solid colour + weight 500 + 24px indicator
 *
 * DOM contract (from @deepseek-ai/dsh-client-ui-chat + session-inspector):
 *   scrollport      : [data-conversation-scroll]
 *   user message    : [data-chat-flow-kind="input-message"][data-chat-node-key]
 *   node key        = String(event.data.id) == our messageId
 */
window.__ModuleLoader__.load({
  id: '@dsh-local/dsh-wb-timeline',
  factory(require) {
    const PKG = '@dsh-local/dsh-wb-timeline';

    // Layout constants — exact values from WorkBuddy's conversation-history-navigation.
    const TICK_PITCH = 14;          // TG: vertical pitch of ticks when collapsed
    const ROW_PITCH = 28;           // EG: vertical pitch of rows when expanded
    const ROW_HEIGHT = 26;          // ZWe: height of one expanded row
    const ROW_GAP = 2;
    const MAX_EXPANDED_HEIGHT = 400; // QWe
    const PANEL_MIN_WIDTH = 96;
    const PANEL_MAX_WIDTH = 320;
    const COLLAPSED_WIDTH = 40;
    const PANEL_CHROME = 68;        // 24 left pad + 36 text gap + 8 right pad
    const MAX_COMPACT_TICKS = 28;

    const EN = {
      'list.title': 'Your questions',
      'tick.label': 'Go to question {index}',
      'empty.text': 'Attachment only',
      'rail.hint': 'Your questions — hover or focus to open the list',
      'state.locating': 'Locating...',
      'state.loading': 'Loading earlier history...',
      'state.notfound': 'Reached the beginning - not found',
      'state.failed': 'Load failed',
      'foot.hideNative': 'Hide turn nav',
      'setting.hideNative.title': 'Hide built-in turn navigation',
      'setting.hideNative.desc': 'While the question navigator is active, hide dsh’s own turn navigator on the left edge of the chat so the two rails do not duplicate each other.',
    };
    const ZH = {
      'list.title': '本会话的提问',
      'tick.label': '定位到第 {index} 条提问',
      'empty.text': '仅附件',
      'rail.hint': '本会话的提问 — 悬停或聚焦可展开列表',
      'state.locating': '定位中…',
      'state.loading': '加载更早历史…',
      'state.notfound': '到底未找到',
      'state.failed': '加载失败',
      'foot.hideNative': '隐藏轮次导航',
      'setting.hideNative.title': '隐藏自带的轮次导航',
      'setting.hideNative.desc': '启用提问导航时，隐藏 dsh 聊天区左侧自带的「轮次导航」，避免两个导航并存。',
    };
    const DICT = /^zh/i.test((typeof navigator !== 'undefined' && navigator.language) || '') ? ZH : EN;
    function t(key, vars) {
      let s = DICT[key] || EN[key] || key;
      if (vars) for (const k of Object.keys(vars)) s = s.replace('{' + k + '}', String(vars[k]));
      return s;
    }

    // ---------- preference: hide dsh's built-in turn navigator ----------
    // Stored per browser profile in localStorage; default ON (the whole point of
    // this plugin is to replace the native rail). Shared by the settings row and
    // the quick toggle inside the panel.
    const PREF_HIDE_NATIVE = 'dsh-wb-timeline.hideNativeTurnRail';
    function hideNativePref() {
      try {
        const raw = window.localStorage.getItem(PREF_HIDE_NATIVE);
        return raw === null ? true : raw !== '0';
      } catch (_error) { return true; }
    }
    function setHideNativePref(next) {
      try { window.localStorage.setItem(PREF_HIDE_NATIVE, next ? '1' : '0'); } catch (_error) { /* non-critical */ }
      applyNativeHide();
      try {
        window.dispatchEvent(new CustomEvent('wbnav-pref-change'));
      } catch (_error) {
        try { window.dispatchEvent(new Event('wbnav-pref-change')); } catch (_e2) { /* non-critical */ }
      }
    }

    const CSS = [
      // Theme tokens — switched by JS (data-theme=dark) based on the page's real
      // rendered background, so manual dark mode works even when the OS/media
      // query still reports light. Palette mirrors WorkBuddy's popover tokens.
      '.wbnav-host{position:fixed;pointer-events:none;z-index:2147482000;font:inherit;',
      '--wbnav-solid:#000;--wbnav-primary:#000;--wbnav-tertiary:rgba(0,0,0,.5);',
      '--wbnav-bg:rgba(255,255,255,.9);--wbnav-border:#dedede;--wbnav-tick:rgba(0,0,0,.2);',
      '--wbnav-thumb:rgba(0,0,0,.2);',
      '--wbnav-switch-off:rgba(0,0,0,.24);--wbnav-switch-on:#141414;',
      '--wbnav-switch-knob-off:#fff;--wbnav-switch-knob-on:#fff;',
      '--wbnav-shadow:0 4px 12px -4px rgba(0,0,0,.06),0 3px 6px -8px rgba(0,0,0,.06);',
      '--wbnav-r:16px;',
      '--wbnav-expand:.543s;--wbnav-collapse:.343s;',
      '--wbnav-ease-expand:cubic-bezier(.16,1,.3,1);--wbnav-ease-collapse:cubic-bezier(.45,0,.3,1);',
      '}',

      '.wbnav-host[data-theme=dark]{--wbnav-solid:#fff;--wbnav-primary:#fff;--wbnav-tertiary:rgba(255,255,255,.5);',
      '--wbnav-bg:rgba(36,36,36,.9);--wbnav-border:#3d3d3d;--wbnav-tick:rgba(255,255,255,.2);',
      '--wbnav-thumb:rgba(255,255,255,.2);--wbnav-switch-off:rgba(255,255,255,.26);--wbnav-switch-on:#f5f5f5;',
      '--wbnav-switch-knob-off:#f5f5f5;--wbnav-switch-knob-on:#1c1c1c;',
      '--wbnav-shadow:0 4px 16px rgba(0,0,0,.55);}',

      // Navigation root: anchored 16px from the right edge, vertically centered.
      '.wbnav-root{position:absolute;top:50%;right:16px;width:40px;height:var(--wbnav-outer-h,0px);',
      'transform:translateY(-50%);pointer-events:none;}',
      // Invisible hit strip — only the compact tick cluster area triggers expand,
      // not the whole right edge of the conversation.
      '.wbnav-hit{position:absolute;top:50%;right:0;width:40px;height:var(--wbnav-compact-h,0px);',
      'transform:translateY(-50%);pointer-events:auto;cursor:default;background:transparent;border:0;padding:0;}',
      '.wbnav-hit:focus-visible{outline:2px solid var(--wbnav-solid);outline-offset:-2px;border-radius:12px;}',
      '.wbnav-root[data-open] .wbnav-hit{pointer-events:none;}',

      '.wbnav-panel-outer{position:absolute;top:50%;right:0;width:var(--wbnav-panel-w,120px);',
      'height:var(--wbnav-outer-h,0px);transform:translateY(-50%);pointer-events:none;}',

      // The panel is clipped to the 40px tick strip while collapsed, then the
      // clip-path opens to the full card — the same "grow out of the ticks" motion
      // WorkBuddy uses.
      '.wbnav-panel{position:relative;width:100%;height:100%;border-radius:var(--wbnav-r);overflow:hidden;',
      'pointer-events:none;',
      'clip-path:inset(var(--wbnav-closed-inset,0px) 0 var(--wbnav-closed-inset,0px) calc(100% - 40px) round var(--wbnav-r));',
      'transition:clip-path var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-panel{',
      'clip-path:inset(var(--wbnav-expanded-inset,0px) 0 var(--wbnav-expanded-inset,0px) 0 round var(--wbnav-r));',
      'pointer-events:auto;transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',

      '.wbnav-surface{position:absolute;top:var(--wbnav-closed-inset,0px);right:0;bottom:var(--wbnav-closed-inset,0px);',
      'left:calc(100% - 40px);border:.5px solid var(--wbnav-border);border-radius:var(--wbnav-r);opacity:0;',
      'background:var(--wbnav-bg);box-shadow:var(--wbnav-shadow);backdrop-filter:blur(8px);',
      'transition:top var(--wbnav-collapse) var(--wbnav-ease-collapse),bottom var(--wbnav-collapse) var(--wbnav-ease-collapse),',
      'left var(--wbnav-collapse) var(--wbnav-ease-collapse),opacity var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-surface{top:var(--wbnav-expanded-inset,0px);bottom:var(--wbnav-expanded-inset,0px);',
      'left:0;opacity:1;transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',

      '.wbnav-list{position:absolute;top:var(--wbnav-expanded-inset,0px);right:0;width:100%;',
      'height:var(--wbnav-expanded-h,0px);overflow:hidden;scrollbar-width:none;pointer-events:none;}',
      '.wbnav-list::-webkit-scrollbar{display:none;width:4px;}',
      '.wbnav-root[data-open] .wbnav-list{overflow-y:auto;pointer-events:auto;overscroll-behavior:contain;',
      'scrollbar-width:thin;scrollbar-color:var(--wbnav-thumb) transparent;}',
      '.wbnav-root[data-open] .wbnav-list::-webkit-scrollbar{display:block;}',
      '.wbnav-root[data-open] .wbnav-list::-webkit-scrollbar-thumb{background:var(--wbnav-thumb);border-radius:99px;}',
      '.wbnav-root[data-open] .wbnav-list::-webkit-scrollbar-track{background:transparent;}',
      '.wbnav-rows{position:relative;width:100%;height:var(--wbnav-rows-h,0px);}',

      // One item serves as both the collapsed tick and the expanded row.
      '.wbnav-item{position:absolute;left:0;right:0;top:-13px;height:26px;min-width:0;padding:3px 8px 3px 24px;',
      'box-sizing:border-box;display:flex;justify-content:flex-end;align-items:center;gap:12px;',
      'background:transparent;border:0;color:var(--wbnav-tertiary);',
      'font-family:inherit;font-size:13px;font-weight:400;line-height:20px;text-align:right;white-space:nowrap;',
      'cursor:default;pointer-events:none;transform:translateY(var(--wbnav-cy,0px));',
      'transition:transform var(--wbnav-collapse) var(--wbnav-ease-collapse),color var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-item{pointer-events:auto;cursor:pointer;transform:translateY(var(--wbnav-ey,0px));',
      'transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',
      '.wbnav-item:focus-visible{outline:2px solid var(--wbnav-solid);outline-offset:-2px;border-radius:8px;}',

      '.wbnav-text{flex:1 0 0;min-width:0;margin-right:36px;box-sizing:border-box;',
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      'opacity:0;transform:translateX(16px);',
      'transition:opacity var(--wbnav-collapse) var(--wbnav-ease-collapse),transform var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-text{opacity:1;transform:translateX(0);',
      'transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',

      '.wbnav-indicator{position:absolute;top:50%;right:16px;width:8px;height:0;',
      'border-top:2px solid var(--wbnav-tick);transform:translateY(-50%);',
      'transition:right var(--wbnav-collapse) var(--wbnav-ease-collapse),width var(--wbnav-collapse) var(--wbnav-ease-collapse),',
      'border-color var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-indicator{right:8px;',
      'transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',
      '.wbnav-item[data-active] .wbnav-indicator{width:24px;border-top-color:var(--wbnav-solid);}',

      // WorkBuddy hover / active states: label slides right 8px, indicator grows.
      '.wbnav-root[data-open] .wbnav-item:hover{color:var(--wbnav-primary);}',
      '.wbnav-root[data-open] .wbnav-item:hover .wbnav-text{transform:translateX(8px);}',
      '.wbnav-root[data-open] .wbnav-item:hover .wbnav-indicator{width:16px;border-top-color:currentColor;}',
      '.wbnav-root[data-open] .wbnav-item[data-active]{color:var(--wbnav-solid);font-weight:500;}',
      '.wbnav-root[data-open] .wbnav-item[data-active] .wbnav-text{transform:translateX(0);}',
      '.wbnav-root[data-open] .wbnav-item[data-active] .wbnav-indicator{width:24px;border-top-color:currentColor;}',

      // Hidden measurer used to size the panel to its text (WorkBuddy uses a sizer grid).
      '.wbnav-sizer{position:absolute;visibility:hidden;height:0;overflow:hidden;width:max-content;',
      'font-family:inherit;font-size:13px;line-height:20px;white-space:nowrap;pointer-events:none;}',

      // Transient status pill shown only while jumping/loading history.
      '.wbnav-diag{position:absolute;right:0;top:-30px;max-width:var(--wbnav-panel-w,160px);padding:2px 8px;',
      'border-radius:99px;font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
      'background:var(--wbnav-bg);border:.5px solid var(--wbnav-border);color:var(--wbnav-tertiary);',
      'backdrop-filter:blur(8px);pointer-events:none;}',

      '.wbnav-flash{position:fixed;pointer-events:none;z-index:2147483000;border-radius:6px;',
      'background:rgba(59,130,246,.28);mix-blend-mode:multiply;}',

      // Footer quick toggle inside the expanded panel: hide dsh's built-in turn
      // navigator. Sits below the question rows, fades in only while expanded.
      '.wbnav-foot{position:absolute;left:0;right:0;top:var(--wbnav-foot-top,9999px);height:32px;box-sizing:border-box;',
      'display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:0 8px 0 16px;',
      'border-top:.5px solid var(--wbnav-border);color:var(--wbnav-tertiary);',
      'opacity:0;pointer-events:none;transition:opacity var(--wbnav-collapse) var(--wbnav-ease-collapse);}',
      '.wbnav-root[data-open] .wbnav-foot{opacity:1;pointer-events:auto;transition-duration:var(--wbnav-expand);transition-timing-function:var(--wbnav-ease-expand);}',
      '.wbnav-foot-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;text-align:right;}',
      '.wbnav-foot-switch{position:relative;flex:0 0 auto;width:28px;height:16px;padding:2px;border:0;border-radius:999px;',
      'background:var(--wbnav-switch-off);cursor:pointer;transition:background 120ms ease;box-sizing:border-box;}',
      '.wbnav-foot-switch[aria-checked="true"]{background:var(--wbnav-switch-on);}',
      '.wbnav-foot-switch:focus-visible{outline:2px solid var(--wbnav-solid);outline-offset:2px;}',
      '.wbnav-foot-knob{display:block;width:12px;height:12px;border-radius:50%;background:var(--wbnav-switch-knob-off);transition:transform 120ms ease,background 120ms ease;}',
      '.wbnav-foot-switch[aria-checked="true"] .wbnav-foot-knob{transform:translateX(12px);background:var(--wbnav-switch-knob-on);}',

      // While our preference is ON, hide dsh's own turn navigator (left rail).
      'html[data-wbnav-hide-native] [data-wbnav-native-turnnav]{display:none !important;}',

      // Settings row registered into dsh Settings (mirrors the official row metrics).
      '.wbnav-set-row{border-bottom:.5px solid var(--dsw-alias-border-l2,#e5e5e5);justify-content:space-between;align-items:center;gap:24px;padding:16px 0;display:flex;}',
      '.wbnav-set-copy{min-width:0;flex:1 1 auto;}',
      '.wbnav-set-title{font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary,#1a1a1a);}',
      '.wbnav-set-desc{color:var(--dsw-alias-label-secondary,#737373);margin-top:4px;font-size:12px;line-height:18px;}',
      '.wbnav-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;',
      'background:var(--dsw-alias-border-l3,#c8c8c8);cursor:pointer;transition:background 120ms ease;}',
      '.wbnav-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe);}',
      '.wbnav-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);outline-offset:2px;}',
      '.wbnav-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);transition:transform 120ms ease,background 120ms ease;}',
      '.wbnav-switch[aria-checked="true"] .wbnav-switch-thumb{transform:translateX(16px);background:var(--dsw-alias-label-primary-foreground,#fff);}',

      '@media (prefers-reduced-motion: reduce){.wbnav-panel,.wbnav-surface,.wbnav-item,.wbnav-text,.wbnav-indicator,.wbnav-foot{transition:none !important;}}',
    ].join('\n');

    // ---------- data sources ----------
    // dsh sends a "quote reply" as plain markdown: the quoted assistant text is
    // prepended to the user's own words as a blockquote:
    //   "> model sentence\n\nwhat the user actually said"
    // A navigator row must show what the USER said, not the quoted sentence —
    // otherwise the row reads like a message from the model / a sub-agent.
    function cleanLabel(raw) {
      let text = String(raw || '').replace(/\r/g, '');
      const lines = text.split('\n');
      let i = 0;
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) i++;
      let rest = i;
      while (rest < lines.length && lines[rest].trim() === '') rest++;
      if (i > 0 && rest < lines.length) text = lines.slice(rest).join(' ');
      text = text.replace(/\s+/g, ' ').trim();
      if (text.length > 200) text = text.slice(0, 200) + '…';
      return text;
    }

    function readQuestionsCtx(win) {
      if (!win || !Array.isArray(win.entries)) return [];
      const out = [];
      const seen = new Set();
      for (const entry of win.entries) {
        const event = entry && entry.event;
        if (!event || entry.type !== 'event' || event.type !== 'user/message') continue;
        const data = event.data;
        if (!data || !data.source || data.source.kind !== 'user') continue;
        if (event.surfaceOp && typeof event.surfaceOp === 'object' && event.surfaceOp.op === 'replace') continue;
        const id = data.id;
        if (id === undefined || id === null) continue;
        const messageId = String(id);
        if (seen.has(messageId)) continue;
        let text = '';
        if (Array.isArray(data.content)) {
          for (const block of data.content) {
            if (block && block.type === 'text' && typeof block.text === 'string') text += block.text + '\n';
          }
        }
        seen.add(messageId);
        out.push({ seq: Number(event.seq), messageId, text: cleanLabel(text) });
      }
      return out;
    }

    // Fallback that needs NO ctx at all: read the user messages straight out of
    // the rendered conversation. This is what keeps the ruler alive on cold start.
    // Only user-author flow rows count as questions: dsh renders model→sub-agent
    // prompts / injected context as "context" / "turn-trigger" nodes, and those
    // must NEVER become navigator rows (they are execution process, not questions).
    const USER_FLOW_SELECTOR = [
      '[data-chat-flow-kind="user"][data-chat-node-key]',
      '[data-chat-flow-kind="steering"][data-chat-node-key]',
      '[data-chat-flow-kind="question-reply"][data-chat-node-key]',
    ].join(', ');

    // innerText forces a synchronous layout for every message node, which got
    // expensive on long conversations when this ran on every poll tick. Cache
    // the rendered label per node and only re-read when its text length changes.
    const DOM_LABEL_CACHE = new Map();
    function domLabel(el) {
      let rawLen = 0;
      let raw = '';
      try { raw = el.textContent || ''; rawLen = raw.length; } catch (_error) { raw = ''; }
      const hit = DOM_LABEL_CACHE.get(el);
      if (hit && hit.len === rawLen) return hit.label;
      let text = '';
      try { text = el.innerText || raw; } catch (_error) { text = raw; }
      const label = cleanLabel(text);
      if (DOM_LABEL_CACHE.size > 400) DOM_LABEL_CACHE.clear();
      DOM_LABEL_CACHE.set(el, { len: rawLen, label });
      return label;
    }

    function readQuestionsDOM() {
      let scope = mainChatRoot();
      let nodes = scope.querySelectorAll(USER_FLOW_SELECTOR);
      if (!nodes.length) nodes = document.querySelectorAll(USER_FLOW_SELECTOR);
      // Legacy dsh builds labelled every input as "input-message"; keep a guarded
      // fallback for them, skipping the process body and known injected prefixes.
      if (!nodes.length) {
        const legacy = document.querySelectorAll('[data-chat-flow-kind="input-message"][data-chat-node-key]');
        nodes = Array.from(legacy).filter(el =>
          !el.closest('[data-sidebar-right-session]') &&
          !el.closest('[data-step-process-body]') &&
          !/^(Agent\s|Latest status of action cards|The working directory changed|<system-reminder>)/.test(
            (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()));
      }
      if (!nodes.length) return [];
      const out = [];
      const seen = new Set();
      let seq = 0;
      for (const el of nodes) {
        if (el.closest('[data-sidebar-right-session]')) continue;
        const mid = String(el.getAttribute('data-chat-node-key') || '');
        if (!mid || seen.has(mid)) continue;
        seen.add(mid);
        out.push({ seq: seq++, messageId: mid, text: domLabel(el) });
      }
      return out;
    }

    // ---------- hide dsh's built-in turn navigator ----------
    // The native rail is the <nav aria-label="轮次导航"> rendered by ui-chat's
    // TurnNavigator inside the conversation view. Its CSS-module classes are
    // hashed, so identify it by role/label and mark it with our own attribute;
    // CSS then hides it while the preference is ON.
    function isNativeTurnNav(nav) {
      if (!nav || nav.tagName !== 'NAV') return false;
      const label = nav.getAttribute('aria-label') || '';
      if (/轮次导航|turn[\s_-]*nav/i.test(label)) return true;
      const inChat = nav.closest('[data-slot="main.conversation"]') !== null
        || nav.closest('[data-slot="conversation.view"]') !== null
        || nav.closest('[data-conversation-scroll]') !== null;
      if (!inChat) return false;
      for (const btn of nav.querySelectorAll('button[aria-label]')) {
        const l = btn.getAttribute('aria-label') || '';
        if (/跳转到第|jump to (turn|round)/i.test(l)) return true;
      }
      return false;
    }
    function markNativeTurnNavs() {
      try {
        for (const nav of document.querySelectorAll('nav')) {
          if (nav.hasAttribute('data-wbnav-native-turnnav')) continue;
          if (isNativeTurnNav(nav)) nav.setAttribute('data-wbnav-native-turnnav', '');
        }
      } catch (_error) { /* non-critical */ }
    }
    function applyNativeHide() {
      markNativeTurnNavs();
      try {
        const root = document.documentElement;
        const on = hideNativePref();
        if (on) { if (!root.hasAttribute('data-wbnav-hide-native')) root.setAttribute('data-wbnav-hide-native', ''); }
        else if (root.hasAttribute('data-wbnav-hide-native')) root.removeAttribute('data-wbnav-hide-native');
      } catch (_error) { /* non-critical */ }
    }

    // dsh Settings → General → display group ("会话偏好") row. The row uses the
    // same metrics as official rows and is themed by dsw tokens.
    function registerSettingsRow(ctx) {
      if (S.settingsRowTried) return;
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') return;
      let React = null;
      try { React = require('react'); } catch (_error) { React = null; }
      if (!React || typeof React.createElement !== 'function') return;
      S.settingsRowTried = true;
      const h = React.createElement;
      function RailSettingRow() {
        const [on, setOn] = React.useState(hideNativePref());
        React.useEffect(() => {
          const syncPref = () => setOn(hideNativePref());
          window.addEventListener('wbnav-pref-change', syncPref);
          syncPref();
          return () => window.removeEventListener('wbnav-pref-change', syncPref);
        }, []);
        return h('div', { className: 'wbnav-set-row', 'data-wbnav-setting': 'native-rail' },
          h('div', { className: 'wbnav-set-copy' },
            h('div', { className: 'wbnav-set-title' }, t('setting.hideNative.title')),
            h('div', { className: 'wbnav-set-desc' }, t('setting.hideNative.desc'))),
          h('button', {
            type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false',
            'aria-label': t('setting.hideNative.title'), className: 'wbnav-switch',
            onClick: () => setHideNativePref(!hideNativePref()),
          }, h('span', { className: 'wbnav-switch-thumb' })));
      }
      try {
        S.disposeSettingsRow = ctx.slots.inject('settings.general.group.display.item', () => {
          try {
            return ctx.slots.register({
              name: 'settings.general.group.display.item',
              id: PKG + ':hide-native-rail',
              order: 120,
            }, RailSettingRow);
          } catch (_error) { return () => {}; }
        });
      } catch (_error) { /* settings slot unavailable — panel toggle still works */ }
    }

    // ---------- DOM helpers ----------
    function mainChatRoot() {
      const roots = document.querySelectorAll(
        '[data-slot="main.conversation"] [data-slot="conversation.view"] [data-chat-flow]',
      );
      for (const el of roots) {
        if (el.closest('[data-sidebar-right-session]') === null) return el;
      }
      // NEVER fall back to `document`: document.closest() is not a function and
      // throws on cold start when the conversation DOM has not mounted yet.
      // document.body is a safe Element with .closest/.querySelectorAll.
      return document.querySelector('[data-slot="conversation.view"]') || document.body;
    }
    function scrollport() {
      const root = mainChatRoot();
      if (root && typeof root.closest === 'function') {
        const p = root.closest('[data-conversation-scroll]');
        if (p) return p;
      }
      return document.querySelector('[data-conversation-scroll]');
    }
    function displayed(element) {
      if (!element.isConnected || element.closest('[hidden]') !== null) return false;
      for (let p = element; p !== null; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    }
    function hasRenderedBox(element) {
      if (!displayed(element)) return false;
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    }
    function isUserFlow(el) {
      const kind = el.getAttribute('data-chat-flow-kind') || '';
      return kind === 'user' || kind === 'steering' || kind === 'question-reply';
    }
    // The ctx question source carries the bare message id (a UUID), while dsh's
    // DOM node key may wrap it (e.g. "input-message:<id>:start"). Equality
    // alone therefore misses whenever the richer ctx source wins, and the old
    // 14-char text fallback then picked the WRONG row for similar questions
    // ("帮我看下这个项目https://github..." vs "看下这个项目https://github...").
    // Match the id inside the key instead, and make text fallback use a long
    // whitespace-free prefix.
    function compactText(value) {
      return String(value || '').replace(/\s+/g, '');
    }
    function keyLooksLikeMessage(key, messageId) {
      if (!key || !messageId) return false;
      const id = String(messageId);
      if (!id) return false;
      if (key === id) return true;
      return id.length >= 8 && key.indexOf(id) >= 0;
    }
    function findChatTargets(root, question) {
      const nodeKey = String(question.messageId);
      const nodes = root.querySelectorAll(
        '[data-chat-call-id], [data-chat-node-key], [data-chat-group-key], [data-chat-turn]',
      );
      const exact = [];
      for (const el of nodes) {
        if (el.closest('[data-sidebar-right-session]') !== null) continue;
        // Real user messages can live inside a folded turn-process block
        // ([data-step-process-body]) once a turn is complete — so never skip by
        // location; matching by id still excludes model→sub-agent / context rows,
        // which have their own keys.
        if (keyLooksLikeMessage(el.dataset.chatNodeKey || '', nodeKey)) exact.push(el);
      }
      if (exact.length) {
        // Prefer a rendered user row over a hidden/related one with the same key.
        return exact.sort((a, b) => (isUserFlow(b) ? 1 : 0) - (isUserFlow(a) ? 1 : 0));
      }
      // Text fallback: compare a long, whitespace-free prefix and take the
      // longest prefix that matches anything, so a shorter question which is a
      // prefix/substring of another one can never hijack the other's row.
      const needle = compactText(cleanLabel(question.text || ''));
      if (needle.length < 4) return [];
      const candidates = [];
      for (const el of nodes) {
        if (el.closest('[data-sidebar-right-session]') !== null) continue;
        if (!isUserFlow(el)) continue;
        candidates.push({ el, body: compactText(el.textContent || '') });
      }
      for (const len of [64, 40, 28, 20]) {
        if (needle.length <= len && len !== 64) continue;
        const prefix = needle.slice(0, Math.min(len, needle.length));
        const hits = candidates.filter(c => c.body.indexOf(prefix) >= 0).map(c => c.el);
        if (hits.length) return hits;
      }
      if (needle.length <= 20) {
        const hits = candidates.filter(c => c.body.indexOf(needle) >= 0).map(c => c.el);
        if (hits.length) return hits;
      }
      return [];
    }
    function materialize(initial, root) {
      const hidden = [];
      for (let el = initial; el !== null && el !== root; el = el.parentElement) {
        if (el.getAttribute('hidden') === 'until-found') hidden.push(el);
      }
      const port = root.closest('[data-conversation-scroll]') || document.querySelector('[data-conversation-scroll]');
      if (hidden.length > 0 || !hasRenderedBox(initial)) {
        if (port) port.dispatchEvent(new Event('beforematch'));
      }
      for (const el of hidden.reverse()) el.dispatchEvent(new Event('beforematch'));
    }
    function flash(row) {
      try {
        const rect = row.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const overlay = document.createElement('div');
        Object.assign(overlay.style, {
          left: rect.left + 'px', top: rect.top + 'px',
          width: rect.width + 'px', height: Math.min(rect.height, 90) + 'px',
        });
        overlay.className = 'wbnav-flash';
        overlay.setAttribute('aria-hidden', 'true');
        document.body.appendChild(overlay);
        const anim = overlay.animate([{ opacity: .5 }, { opacity: 0 }], { duration: 760 });
        anim.onfinish = () => overlay.remove();
      } catch (_error) { /* non-critical */ }
    }
    function behavior() {
      return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto' : 'smooth';
    }
    // Completed turns with tool activity are folded by dsh into a process group
    // ([data-step-process]); their user message row sits inside the collapsed
    // body and has no rendered box. Click the group's disclosure button so the
    // target becomes visible before we scroll to it.
    function unfoldProcess(row) {
      let clicked = false;
      for (let el = row.parentElement; el !== null && el !== document.body; el = el.parentElement) {
        if (typeof el.hasAttribute !== 'function' || !el.hasAttribute('data-step-process')) continue;
        const buttons = el.querySelectorAll('button[aria-expanded]');
        for (const btn of buttons) {
          if (btn.getAttribute('aria-expanded') === 'false') {
            try { btn.click(); clicked = true; } catch (_error) { /* non-critical */ }
            break;
          }
        }
      }
      return clicked;
    }

    // Scroll to the question's row. Re-queries the DOM on every retry because
    // unfolding a process group re-renders the rows and detaches old references.
    function scrollToQuestion(question, onDiag, attempt, onMissing) {
      const root = mainChatRoot();
      let rows = findChatTargets(root, question);
      if (rows.length === 0 && root !== document) rows = findChatTargets(document, question);
      if (rows.length === 0) {
        if (onMissing) onMissing();
        else if (onDiag) onDiag(t('state.notfound'));
        return;
      }
      let target = rows.find(hasRenderedBox);
      if (!target) {
        const row = rows[0];
        materialize(row, root);
        if (attempt === 0) unfoldProcess(row);
        if (attempt < 24 && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => scrollToQuestion(question, onDiag, attempt + 1, onMissing));
          return;
        }
        if (onDiag) onDiag('行未渲染 → 加载历史');
        if (onMissing) onMissing();
        return;
      }
      try { target.scrollIntoView({ behavior: behavior(), block: 'center', inline: 'nearest' }); }
      catch (_error) { try { target.scrollIntoView(); } catch (_e2) { /* non-critical */ } }
      flash(target);
      if (onDiag) onDiag('已跳转 ✓');
    }
    function geometry(port) {
      if (!port) return null;
      const rect = port.getBoundingClientRect();
      if (rect.width < 300 || rect.height < 160) return null;
      return {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    }

    // Detect the REAL rendered theme (dsh's dark mode may be a manual setting, so
    // prefers-color-scheme alone is not reliable). Walk document/body backgrounds,
    // fall back to the media query only if both are transparent.
    function pageIsDark() {
      try {
        const darkOf = (color) => {
          const m = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(color || '');
          if (!m) return null;
          const alpha = m[4] === undefined ? 1 : Number(m[4]);
          if (alpha === 0) return null;
          return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) < 128;
        };
        for (const el of [document.body, document.documentElement]) {
          if (!el) continue;
          const dark = darkOf(getComputedStyle(el).backgroundColor);
          if (dark !== null) return dark;
        }
      } catch (_error) { /* fall through */ }
      return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
    }

    // ---------- shared singleton state (survives repeated factory evaluation) ----------
    const STATE_KEY = '__dshWbTimelineV5State__';
    let S = (typeof window !== 'undefined') && window[STATE_KEY];
    if (!S) {
      S = {
        booted: false, ctx: null,
        questions: [], box: null, open: false, activeSeq: null,
        signature: '', lastPort: null, scrollBound: null, lastSessionId: undefined,
        host: null, styleEl: null, root: null, hit: null, panelOuter: null, panel: null,
        list: null, rows: null, sizer: null, diagLine: null, timer: null,
        diagTimer: null, themeTick: 0, metrics: null,
        items: null, foot: null, footSwitch: null, footLabel: null,
        settingsRowTried: false, disposeSettingsRow: null,
      };
      if (typeof window !== 'undefined') window[STATE_KEY] = S;
    }
    if (!Array.isArray(S.items)) S.items = [];

    function setDiag(message) {
      if (!S.diagLine) return;
      S.diagLine.textContent = message || '';
      S.diagLine.style.display = message ? '' : 'none';
      clearTimeout(S.diagTimer);
      if (message) {
        // Transient status ("已跳转 ✓", "定位中…"): fade out so the list stays clean.
        S.diagTimer = setTimeout(() => {
          if (!S.diagLine) return;
          S.diagLine.textContent = '';
          S.diagLine.style.display = 'none';
        }, 2200);
      }
    }

    function setOpen(next) {
      if (S.open === next) return;
      S.open = next;
      if (S.root) S.root.toggleAttribute('data-open', next);
      if (S.host) S.host.toggleAttribute('data-open', next);
      if (next) requestAnimationFrame(scrollListToActive);
    }

    function scrollListToActive() {
      if (!S.list || !S.metrics) return;
      const h = S.questions.length;
      if (!h) return;
      let idx = S.questions.findIndex(q => q.seq === S.activeSeq);
      if (idx < 0) idx = h - 1;
      const center = 21 + idx * ROW_PITCH;
      const maxScroll = Math.max(0, S.metrics.rowsH - S.metrics.expandedH);
      const top = Math.max(0, Math.min(maxScroll, center - S.metrics.expandedH / 2));
      try { S.list.scrollTop = top; } catch (_error) { /* non-critical */ }
    }

    const FOOTER_HEIGHT = 32;
    const FOOTER_GAP = 6;

    function measurePanelWidth() {
      if (!S.sizer || !S.root) return;
      let max = 0;
      for (const q of S.questions) {
        S.sizer.textContent = q.text || t('empty.text');
        const w = S.sizer.getBoundingClientRect().width;
        if (w > max) max = w;
      }
      // The footer row (label + mini switch + paddings) needs room too.
      S.sizer.textContent = t('foot.hideNative');
      const footW = S.sizer.getBoundingClientRect().width + 56;
      if (footW > max) max = footW;
      const width = Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.ceil(max) + PANEL_CHROME));
      S.root.style.setProperty('--wbnav-panel-w', width + 'px');
    }

    function applyLayout() {
      const h = S.questions.length;
      if (!S.root || !h) return;
      const Tt = Math.min(h, MAX_COMPACT_TICKS);
      const compactH = Tt * TICK_PITCH + 20;
      const fullCompactH = h * TICK_PITCH + 20;
      // Rows block (8px top pad + rows) then the footer row below it.
      const rowsBottom = 8 + (h - 1) * ROW_PITCH + ROW_HEIGHT;
      const footTop = rowsBottom + FOOTER_GAP;
      const contentH = footTop + FOOTER_HEIGHT + 8;
      const expandedH = Math.min(MAX_EXPANDED_HEIGHT, contentH);
      const outerH = Math.max(compactH, expandedH);
      const jt = Math.max(0, (expandedH - fullCompactH) / 2);
      const qt = Math.max(0, Tt - 1) * TICK_PITCH / 2 + 17;
      const closedInset = Math.max(0, outerH / 2 - qt);
      const expandedInset = (outerH - expandedH) / 2;
      const rowsH = Math.max(fullCompactH, contentH);
      S.metrics = { compactH, expandedH, rowsH, jt, footTop };

      const st = S.root.style;
      st.setProperty('--wbnav-compact-h', compactH + 'px');
      st.setProperty('--wbnav-outer-h', outerH + 'px');
      st.setProperty('--wbnav-expanded-h', expandedH + 'px');
      st.setProperty('--wbnav-rows-h', rowsH + 'px');
      st.setProperty('--wbnav-closed-inset', closedInset + 'px');
      st.setProperty('--wbnav-expanded-inset', expandedInset + 'px');
      st.setProperty('--wbnav-foot-top', footTop + 'px');

      for (let i = 0; i < S.items.length; i++) {
        const item = S.items[i];
        item.style.setProperty('--wbnav-cy', (jt + 17 + i * TICK_PITCH) + 'px');
        item.style.setProperty('--wbnav-ey', (21 + i * ROW_PITCH) + 'px');
      }
      measurePanelWidth();
    }

    function renderTicks(force) {
      // Include label text in the signature so a row re-renders when the cleaner
      // data source (ctx vs DOM) changes the wording, not just when ids change.
      const sig = S.questions.map(q => q.messageId + '\u0001' + (q.text || '')).join('|') + '#' + S.questions.length;
      if (!force && sig === S.signature) return;
      S.signature = sig;
      S.activeSeq = null;
      for (const el of S.items) el.remove();
      S.items = [];
      S.questions.forEach((question, index) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'wbnav-item';
        item.setAttribute('data-mid', question.messageId);
        item.setAttribute('data-seq', String(question.seq));
        item.setAttribute('aria-label', t('tick.label', { index: index + 1 }));
        item.tabIndex = -1;
        const text = document.createElement('span');
        text.className = 'wbnav-text';
        text.textContent = question.text || t('empty.text');
        const indicator = document.createElement('span');
        indicator.className = 'wbnav-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        item.appendChild(text);
        item.appendChild(indicator);
        if (S.foot && S.foot.parentElement === S.rows) S.rows.insertBefore(item, S.foot);
        else S.rows.appendChild(item);
        S.items.push(item);
      });
      S.hit.setAttribute('aria-label', t('list.title'));
      S.panelOuter.setAttribute('aria-label', t('list.title'));
      applyLayout();
      updateActive(true);
      if (S.open) scrollListToActive();
    }

    function updateActive(force) {
      const items = S.items;
      for (let i = 0; i < items.length; i++) {
        const active = S.activeSeq !== null && Number(items[i].dataset.seq) === S.activeSeq;
        const was = items[i].getAttribute('data-active') !== null;
        if (force || was !== active) {
          if (active) items[i].setAttribute('data-active', '');
          else items[i].removeAttribute('data-active');
        }
      }
      // More questions than compact slots: keep the active tick windowed in view.
      if (!S.open && S.list && S.metrics && S.questions.length > MAX_COMPACT_TICKS) {
        let idx = S.questions.findIndex(q => q.seq === S.activeSeq);
        if (idx >= 0) {
          const center = S.metrics.jt + 17 + idx * TICK_PITCH;
          const maxScroll = Math.max(0, S.metrics.rowsH - S.metrics.expandedH);
          const top = Math.max(0, Math.min(maxScroll, center - S.metrics.compactH / 2));
          try { S.list.scrollTop = top; } catch (_error) { /* non-critical */ }
        }
      }
    }

    function measureActive() {
      const port = scrollport();
      if (!port) return;
      const root = mainChatRoot();
      const line = port.getBoundingClientRect().top + Math.min(120, port.clientHeight * 0.35);
      const rows = root.querySelectorAll('[data-chat-node-key],[data-chat-turn]');
      let current = null;
      for (const row of rows) {
        const key = row.dataset.chatNodeKey;
        let seq = null;
        for (const question of S.questions) {
          if (keyLooksLikeMessage(key || '', question.messageId)) { seq = question.seq; break; }
        }
        if (seq === null) continue;
        // Folded process rows have no box; they must not win the "current" race.
        if (!hasRenderedBox(row)) continue;
        if (row.getBoundingClientRect().top <= line) current = seq;
      }
      if (current !== S.activeSeq) { S.activeSeq = current; updateActive(false); }
    }
    function bindScroll(port) {
      if (port === S.lastPort) return;
      if (S.scrollBound && S.lastPort) S.lastPort.removeEventListener('scroll', S.scrollBound);
      S.lastPort = port;
      S.scrollBound = null;
      if (port) {
        // Coalesce scroll events into one measurement per animation frame; the
        // previous version ran a full-conversation layout read on every event.
        S.scrollBound = () => {
          if (S.scrollTick) return;
          const schedule = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
          S.scrollTick = schedule(() => { S.scrollTick = 0; measureActive(); });
        };
        port.addEventListener('scroll', S.scrollBound, { passive: true });
      }
    }
    function jump(question) {
      setDiag(t('state.locating'));
      setOpen(true);
      let loading = false;
      const loadMore = (rounds) => {
        if (loading) return;
        if (rounds > 12) { setDiag(t('state.notfound')); return; }
        const ctx = S.ctx;
        if (!ctx || !ctx.sidebarRight || !ctx.sessions) { setDiag(t('state.notfound')); return; }
        let mounted;
        try { mounted = ctx.sidebarRight.mounted.getSnapshot(); } catch (_e) { mounted = undefined; }
        const sid = mounted !== undefined ? mounted : S.lastSessionId;
        let binding;
        try { binding = sid !== undefined ? ctx.sessions.binding(sid) : undefined; } catch (_e) { binding = undefined; }
        if (!binding || !binding.session || typeof binding.session.loadOlder !== 'function') {
          setDiag(t('state.notfound'));
          return;
        }
        loading = true;
        setDiag(t('state.loading'));
        Promise.resolve(binding.session.loadOlder()).then(() => {
          loading = false;
          requestAnimationFrame(() => {
            scrollToQuestion(question, setDiag, 0, () => loadMore(rounds + 1));
          });
        }).catch(() => { loading = false; setDiag(t('state.failed')); });
      };
      // Prefer whatever is already in the DOM (possibly folded inside a process
      // group: unfold and retry first). Only ask for older history if the row
      // is truly absent — or if it never becomes visible.
      const root = mainChatRoot();
      const present = findChatTargets(root, question).length > 0
        || (root !== document && findChatTargets(document, question).length > 0);
      if (present) {
        requestAnimationFrame(() => scrollToQuestion(question, setDiag, 0, () => loadMore(0)));
      } else {
        loadMore(0);
      }
    }
    function sync() {
      // Last line of defence: if anything below throws, surface the REAL error
      // in the diagnostic bar instead of silently aborting (which previously
      // surfaced as the misleading framework-level "root.close" message).
      try { syncInner(); }
      catch (err) {
        const msg = 'ERR ' + (err && err.message ? err.message : String(err));
        document.documentElement.setAttribute('data-wbnav-state', msg);
        if (S.host) S.host.style.display = 'none';
      }
    }
    function syncFoot() {
      if (!S.footSwitch) return;
      const on = hideNativePref();
      const want = on ? 'true' : 'false';
      if (S.footSwitch.getAttribute('aria-checked') !== want) S.footSwitch.setAttribute('aria-checked', want);
    }
    function syncInner() {
      if (!S.host) return;
      // Keep the native turn navigator hidden according to the preference
      // (re-marked every tick because switching sessions re-renders it).
      applyNativeHide();
      syncFoot();
      // Match the real page theme (light/dark) — checked every ~1.2s.
      if ((S.themeTick++ % 4) === 0) {
        const want = pageIsDark() ? 'dark' : 'light';
        if (S.host.getAttribute('data-theme') !== want) S.host.setAttribute('data-theme', want);
      }
      const port = scrollport();
      if (port !== S.lastPort) bindScroll(port);

      // Prefer the rich ctx event source; fall back to reading the DOM.
      let questions = [];
      let source = 'dom';
      const ctx = S.ctx;
      if (ctx && ctx.sidebarRight && ctx.sessions) {
        try {
          const mounted = ctx.sidebarRight.mounted.getSnapshot();
          const sid = mounted !== undefined ? mounted : S.lastSessionId;
          if (mounted !== undefined) S.lastSessionId = mounted;
          const binding = sid !== undefined ? ctx.sessions.binding(sid) : undefined;
          const snap = binding ? binding.eventSource.getSnapshot() : undefined;
          // Rebuilding the question list from the whole event log every 300ms
          // is wasted work while the conversation is idle. Cache it keyed by the
          // snapshot's entries array and tail entry; recompute only on change.
          const entries = snap && Array.isArray(snap.entries) ? snap.entries : null;
          const len = entries ? entries.length : 0;
          const tail = len ? entries[len - 1] : null;
          const cache = S.ctxCache;
          if (entries && cache && cache.len === len && cache.tail === tail) {
            questions = cache.out;
          } else {
            questions = readQuestionsCtx(snap);
            S.ctxCache = { len, tail, out: questions };
          }
          if (questions.length) source = 'ctx';
        } catch (_e) { /* fall through to DOM */ }
      }
      if (!questions.length) questions = readQuestionsDOM();
      S.questions = questions;
      S.box = geometry(port);

      document.documentElement.setAttribute('data-wbnav-state',
        'q=' + questions.length + ' src=' + source + ' geo=' + (S.box ? 'y' : 'n')
        + ' host=' + (S.host.style.display === 'block' ? 'y' : 'n'));

      if (questions.length < 1 || S.box === null) {
        if (S.open) setOpen(false);
        S.host.style.display = 'none';
        return;
      }
      S.host.style.display = 'block';
      // Host covers the conversation scrollport; the navigation root anchors
      // itself to its right edge and centers vertically, like WorkBuddy.
      S.host.style.top = S.box.top + 'px';
      S.host.style.left = S.box.left + 'px';
      S.host.style.width = S.box.width + 'px';
      S.host.style.height = S.box.height + 'px';
      const sigBefore = S.signature;
      const boxKey = S.box.top + ',' + S.box.left + ',' + S.box.height;
      const boxChanged = boxKey !== S.lastBoxKey;
      S.lastBoxKey = boxKey;
      renderTicks(false);
      // Only re-scan every conversation row for the active question when
      // something actually changed; scrolling is handled by bindScroll's rAF.
      // A slow background refresh (every 4th tick) catches late DOM growth.
      S.measureTick = (S.measureTick || 0) + 1;
      if (S.signature !== sigBefore || boxChanged || (S.measureTick % 4) === 0) measureActive();
    }

    // ---------- FACTORY-LEVEL SELF-START (the core fix) ----------
    function boot() {
      if (S.booted || !document.body) return;
      S.booted = true;

      const styleEl = document.createElement('style');
      styleEl.setAttribute('data-wbnav-style', '');
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
      S.styleEl = styleEl;

      const host = document.createElement('div');
      host.className = 'wbnav-host';
      host.setAttribute('data-dsh-wb-timeline', '');
      host.style.display = 'none';
      S.host = host;

      const root = document.createElement('div');
      root.className = 'wbnav-root';
      root.setAttribute('role', 'group');
      S.root = root;

      const hit = document.createElement('button');
      hit.type = 'button';
      hit.className = 'wbnav-hit';
      hit.setAttribute('aria-label', t('list.title'));
      S.hit = hit;

      const panelOuter = document.createElement('div');
      panelOuter.className = 'wbnav-panel-outer';
      panelOuter.setAttribute('role', 'group');
      S.panelOuter = panelOuter;

      const panel = document.createElement('div');
      panel.className = 'wbnav-panel';
      S.panel = panel;

      const surface = document.createElement('div');
      surface.className = 'wbnav-surface';
      surface.setAttribute('aria-hidden', 'true');

      const list = document.createElement('div');
      list.className = 'wbnav-list';
      S.list = list;

      const rows = document.createElement('div');
      rows.className = 'wbnav-rows';
      S.rows = rows;

      // Footer quick toggle: hide dsh's built-in turn navigator.
      const foot = document.createElement('div');
      foot.className = 'wbnav-foot';
      const footLabel = document.createElement('span');
      footLabel.className = 'wbnav-foot-label';
      footLabel.textContent = t('foot.hideNative');
      const footSwitch = document.createElement('button');
      footSwitch.type = 'button';
      footSwitch.className = 'wbnav-foot-switch';
      footSwitch.setAttribute('role', 'switch');
      footSwitch.setAttribute('aria-label', t('setting.hideNative.title'));
      const footKnob = document.createElement('span');
      footKnob.className = 'wbnav-foot-knob';
      footKnob.setAttribute('aria-hidden', 'true');
      footSwitch.appendChild(footKnob);
      foot.appendChild(footLabel);
      foot.appendChild(footSwitch);
      rows.appendChild(foot);
      S.foot = foot;
      S.footSwitch = footSwitch;
      S.footLabel = footLabel;
      footSwitch.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        setHideNativePref(!hideNativePref());
        syncFoot();
      });
      syncFoot();

      const sizer = document.createElement('span');
      sizer.className = 'wbnav-sizer';
      sizer.setAttribute('aria-hidden', 'true');
      S.sizer = sizer;

      const diagLine = document.createElement('div');
      diagLine.className = 'wbnav-diag';
      diagLine.style.display = 'none';
      S.diagLine = diagLine;

      list.appendChild(rows);
      panel.appendChild(surface);
      panel.appendChild(list);
      panel.appendChild(sizer);
      panelOuter.appendChild(panel);
      root.appendChild(hit);
      root.appendChild(panelOuter);
      root.appendChild(diagLine);
      host.appendChild(root);
      document.body.appendChild(host);

      // ---------- interaction ----------
      let closeTimer = 0;
      const openNow = () => {
        clearTimeout(closeTimer);
        setOpen(true);
      };
      const closeSoon = () => {
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => setOpen(false), 140);
      };

      hit.addEventListener('pointerenter', openNow);
      hit.addEventListener('focus', openNow);
      panelOuter.addEventListener('pointerenter', openNow);

      const onLeave = (event) => {
        const to = event.relatedTarget;
        if (to && root.contains(to)) return;
        closeSoon();
      };
      hit.addEventListener('pointerleave', onLeave);
      panelOuter.addEventListener('pointerleave', onLeave);

      root.addEventListener('focusout', (event) => {
        const to = event.relatedTarget;
        if (to && root.contains(to)) return;
        closeSoon();
      });

      const focusItem = (index) => {
        const items = S.items;
        if (!items.length) return;
        const clamped = Math.max(0, Math.min(items.length - 1, index));
        if (items[clamped]) items[clamped].focus();
      };
      hit.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          setOpen(true);
          focusItem(0);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setOpen(true);
          focusItem(event.key === 'ArrowDown' ? 0 : S.questions.length - 1);
        }
      });
      root.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false);
          hit.focus();
          return;
        }
        const target = event.target;
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp')
            && target && target.classList && target.classList.contains('wbnav-item')) {
          event.preventDefault();
          const items = S.items.slice();
          const idx = items.indexOf(target);
          const next = event.key === 'ArrowDown' ? idx + 1 : idx - 1;
          if (items[next]) items[next].focus();
        }
      });
      rows.addEventListener('click', (event) => {
        const item = event.target.closest('.wbnav-item');
        if (!item) return;
        const question = S.questions.find(q => q.messageId === item.dataset.mid);
        if (question) jump(question);
      });

      S.timer = setInterval(sync, 300);
      sync();
    }

    // Boot the instant the script loads; robust to body not being ready yet.
    // Defer the actual DOM/Boot work by a frame + task so the host's page-plugin
    // sync finishes before our polling loop starts competing for the main thread.
    if (typeof document !== 'undefined') {
      const later = (fn) => {
        const run = () => setTimeout(() => { try { fn(); } catch (_error) { /* non-critical */ } }, 0);
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else run();
      };
      if (document.body) later(boot);
      else {
        document.addEventListener('DOMContentLoaded', () => later(boot), { once: true });
        const poll = setInterval(() => {
          if (!document.body) return;
          clearInterval(poll);
          later(boot);
        }, 30);
      }
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'sidebarRight'],
      apply(ctx) {
        // ctx is now purely an OPTIONAL enrichment. The DOM is already alive.
        S.applySeen = true;
        try { S.ctx = ctx; } catch (_error) { /* non-critical */ }
        // Add a real switch row in dsh Settings → General → 会话偏好/外观 group.
        try { registerSettingsRow(ctx); } catch (_error) { /* optional */ }
        sync();
      },
    };
  },
});
