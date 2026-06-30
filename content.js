(() => {
  "use strict";

  if (window.__WEB_EDITER_CONTENT_READY__) {
    return;
  }
  window.__WEB_EDITER_CONTENT_READY__ = true;

  const TOOL_TYPES = {
    highlight: "\u9ad8\u4eae",
    highlightNote: "\u9ad8\u4eae\u6279\u6ce8",
    strike: "\u6a2a\u7ebf",
    strikeNote: "\u6a2a\u7ebf\u6279\u6ce8",
    textbox: "\u6587\u672c\u6846",
    underline: "\u4e0b\u5212\u7ebf",
    underlineNote: "\u4e0b\u5212\u7ebf\u6279\u6ce8"
  };

  const MARK_CLASS = "web-editer-mark";
  const PAGE_KEY_PREFIX = "web-editer:v1:";
  const HISTORY_LIMIT = 200;
  const CONTEXT_LENGTH = 48;
  const ACTION_TOOLS = [
    ["highlight", "\u9ad8\u4eae", "A"],
    ["underline", "\u4e0b\u5212\u7ebf", "U"],
    ["strike", "\u6a2a\u7ebf", "S"],
    ["textbox", "\u6587\u672c\u6846", "T"]
  ];
  const MENU_GAP_ABOVE_ANCHOR = 30;
  const MOUSEUP_ANCHOR_MAX_AGE = 1500;
  const VIEWPORT_MARGIN = 8;
  const NOTE_TYPE_BY_BASE = {
    highlight: "highlightNote",
    strike: "strikeNote",
    underline: "underlineNote"
  };
  const BASE_TYPE_BY_NOTE = {
    highlightNote: "highlight",
    strikeNote: "strike",
    underlineNote: "underline"
  };

  const state = {
    actionUi: null,
    annotations: [],
    enabled: true,
    history: [],
    historyPanel: null,
    isMouseSelecting: false,
    lastSelectionMouseUp: null,
    noteEditor: null,
    pageKey: getPageKey(),
    popnote: null,
    selectionAnchor: null,
    selectionRange: null,
    selectionText: ""
  };

  init();

  function init() {
    if (!document.body || isRestrictedPage()) {
      return;
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      handleMessage(message).then(sendResponse);
      return true;
    });

    document.addEventListener("mouseup", handleDocumentMouseUp, true);
    document.addEventListener("keyup", scheduleSelectionCheck, true);
    document.addEventListener("selectionchange", scheduleSelectionCheck, true);
    document.addEventListener("mousedown", handleDocumentMouseDown, true);
    window.addEventListener("scroll", hideSelectionUi, true);
    window.addEventListener("resize", hideSelectionUi);

    loadPageData().then((data) => {
      state.annotations = data.annotations;
      state.history = data.history;
      renderAnnotations();
    });
  }

  async function handleMessage(message) {
    switch (message?.type) {
      case "WEB_EDITER_GET_STATE":
        return {
          annotationCount: state.annotations.length,
          canAnnotate: Boolean(document.body),
          enabled: state.enabled,
          historyCount: state.history.length
        };
      case "WEB_EDITER_SET_ENABLED":
        setEnabled(Boolean(message.enabled));
        return { ok: true };
      case "WEB_EDITER_SHOW_HISTORY":
        setEnabled(true);
        openHistory();
        return { ok: true };
      case "WEB_EDITER_RERENDER":
        await loadIntoState();
        renderAnnotations();
        return { ok: true };
      case "WEB_EDITER_CLEAR_PAGE":
        await clearPage();
        return { ok: true };
      default:
        return { ok: false };
    }
  }

  function isRestrictedPage() {
    return /^(chrome|edge|about|devtools|chrome-extension):/i.test(location.protocol);
  }

  function getPageKey() {
    return `${PAGE_KEY_PREFIX}${location.origin}${location.pathname}${location.search}`;
  }

  async function loadIntoState() {
    const data = await loadPageData();
    state.annotations = data.annotations;
    state.history = data.history;
  }

  async function loadPageData() {
    const result = await chrome.storage.local.get(state.pageKey);
    const data = result[state.pageKey] || {};
    return {
      annotations: Array.isArray(data.annotations) ? data.annotations : [],
      history: Array.isArray(data.history) ? data.history : []
    };
  }

  async function savePageData() {
    await chrome.storage.local.set({
      [state.pageKey]: {
        annotations: state.annotations,
        history: state.history
      }
    });
  }

  function setEnabled(enabled) {
    state.enabled = enabled;
    if (!enabled) {
      state.isMouseSelecting = false;
      hideSelectionUi();
      closeHistory();
      closeNoteEditor();
    } else {
      scheduleSelectionCheck();
    }
  }

  let selectionTimer = 0;
  function scheduleSelectionCheck() {
    if (!state.enabled) {
      return;
    }
    clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(checkSelection, 80);
  }

  function checkSelection() {
    if (!state.enabled) {
      return;
    }

    if (state.isMouseSelecting) {
      return;
    }

    if (isActiveElementInsideWebEditer() && state.selectionRange) {
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      hideSelectionUi();
      return;
    }

    const range = selection.getRangeAt(0);
    if (!isValidPageRange(range)) {
      hideSelectionUi();
      return;
    }

    const text = selection.toString();
    if (!text.trim()) {
      hideSelectionUi();
      return;
    }

    const selector = buildSelector(range);
    if (!selector) {
      hideSelectionUi();
      return;
    }

    state.selectionRange = range.cloneRange();
    state.selectionText = selector.exact;
    showSelectionMenu(range);
  }

  function isValidPageRange(range) {
    return document.body.contains(range.commonAncestorContainer) && !isInsideWebEditer(range.commonAncestorContainer);
  }

  function showSelectionMenu(range) {
    const anchor = getSelectionUiAnchor(range);
    if (!anchor) {
      hideSelectionUi();
      return;
    }

    const ui = ensureActionUi();
    state.selectionAnchor = anchor;
    ui.classList.add("is-menu-open");
    ui.hidden = false;
    positionActionUi(ui, anchor);
  }

  function getSelectionUiAnchor(range) {
    const mouseAnchor = getRecentMouseUpAnchor();
    if (mouseAnchor) {
      return mouseAnchor;
    }

    const rect = getLastRangeRect(range);
    if (!rect) {
      return null;
    }

    return { rect, type: "range" };
  }

  function getRecentMouseUpAnchor() {
    const point = state.lastSelectionMouseUp;
    if (!point || Date.now() - point.at > MOUSEUP_ANCHOR_MAX_AGE) {
      return null;
    }

    return { type: "mouse", x: point.x, y: point.y };
  }

  function positionActionUi(ui, anchor) {
    const uiWidth = ui.offsetWidth || 132;
    const uiHeight = ui.offsetHeight || 32;
    let left;
    let top;

    if (anchor.type === "mouse") {
      left = anchor.x - uiWidth / 2;
      top = anchor.y - MENU_GAP_ABOVE_ANCHOR - uiHeight;
    } else {
      left = anchor.rect.left + anchor.rect.width / 2 - uiWidth / 2;
      top = anchor.rect.top - MENU_GAP_ABOVE_ANCHOR - uiHeight;
    }

    ui.style.left = `${clamp(left, VIEWPORT_MARGIN, window.innerWidth - uiWidth - VIEWPORT_MARGIN)}px`;
    ui.style.top = `${clamp(top, VIEWPORT_MARGIN, window.innerHeight - uiHeight - VIEWPORT_MARGIN)}px`;
  }

  function getLastRangeRect(range) {
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
    return rects[rects.length - 1] || null;
  }

  function ensureActionUi() {
    if (state.actionUi) {
      return state.actionUi;
    }

    const ui = document.createElement("div");
    ui.className = "web-editer-selection-ui";
    ui.dataset.webEditerUi = "true";
    ui.hidden = true;

    const menu = document.createElement("div");
    menu.className = "web-editer-selection-menu";
    menu.setAttribute("role", "menu");
    for (const [type, label, symbol] of ACTION_TOOLS) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.tool = type;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.textContent = symbol || label;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        createAnnotation(type);
      });
      menu.append(button);
    }

    ui.append(menu);
    document.body.append(ui);
    state.actionUi = ui;
    return ui;
  }

  function hideSelectionUi() {
    if (state.actionUi) {
      state.actionUi.hidden = true;
      state.actionUi.classList.remove("is-menu-open");
    }
    state.lastSelectionMouseUp = null;
    state.selectionAnchor = null;
    state.selectionRange = null;
    state.selectionText = "";
  }

  function handleDocumentMouseDown(event) {
    const target = event.target;
    if (isInsideWebEditer(target)) {
      return;
    }
    if (event.button === 0) {
      state.isMouseSelecting = true;
      state.lastSelectionMouseUp = null;
    }
    if (!target.closest?.(`.${MARK_CLASS}`)) {
      closeNoteEditor();
    }
    if (!state.actionUi?.contains(target)) {
      hideSelectionUi();
    }
  }

  function handleDocumentMouseUp(event) {
    if (!state.enabled || event.button !== 0) {
      return;
    }

    state.isMouseSelecting = false;
    if (isInsideWebEditer(event.target)) {
      return;
    }

    state.lastSelectionMouseUp = {
      at: Date.now(),
      x: event.clientX,
      y: event.clientY
    };
    scheduleSelectionCheck();
  }

  async function createAnnotation(type) {
    const range = state.selectionRange;
    const selectedText = state.selectionText;
    if (!range || !selectedText.trim()) {
      hideSelectionUi();
      return;
    }

    if (!isValidPageRange(range)) {
      hideSelectionUi();
      return;
    }

    const selector = buildSelector(range);
    if (!selector) {
      hideSelectionUi();
      return;
    }

    const mergedAnnotation = mergeSameTypeAnnotation(type, selector);
    if (mergedAnnotation) {
      pushHistory("update", mergedAnnotation);
      await savePageData();
      window.getSelection()?.removeAllRanges();
      hideSelectionUi();
      renderAnnotations();
      renderHistory();
      return;
    }

    const annotation = {
      id: crypto.randomUUID(),
      color: defaultColorFor(type),
      createdAt: new Date().toISOString(),
      exact: selector.exact,
      note: "",
      prefix: selector.prefix,
      position: selector.position,
      suffix: selector.suffix,
      type
    };

    state.annotations.push(annotation);
    pushHistory("create", annotation);
    await savePageData();
    window.getSelection()?.removeAllRanges();
    hideSelectionUi();
    renderAnnotations();

    if (type === "textbox") {
      const mark = findRenderedMark(annotation.id);
      if (mark) {
        openNoteEditor(annotation, mark);
      }
    }
  }

  function mergeSameTypeAnnotation(type, selector) {
    if (!selector.position || !Number.isFinite(selector.position.start) || !Number.isFinite(selector.position.end)) {
      return null;
    }

    const baseType = getBaseAnnotationType(type);
    const matches = state.annotations.filter((annotation) => {
      const position = annotation.position;
      return getBaseAnnotationType(annotation.type) === baseType
        && position
        && Number.isFinite(position.start)
        && Number.isFinite(position.end)
        && rangesTouchOrOverlap(position, selector.position);
    });

    if (!matches.length) {
      return null;
    }

    const target = matches[0];
    const nextStart = Math.min(selector.position.start, ...matches.map((annotation) => annotation.position.start));
    const nextEnd = Math.max(selector.position.end, ...matches.map((annotation) => annotation.position.end));
    const carriedNote = target.note || matches.find((annotation) => annotation.note)?.note || "";
    const carriedColor = target.color || matches.find((annotation) => annotation.color)?.color || defaultColorFor(baseType);

    updateAnnotationSelector(target, selector.pageText, nextStart, nextEnd);
    target.color = carriedColor;
    target.note = carriedNote;
    target.type = carriedNote && NOTE_TYPE_BY_BASE[baseType] ? NOTE_TYPE_BY_BASE[baseType] : baseType;
    target.updatedAt = new Date().toISOString();

    if (matches.length > 1) {
      const mergedIds = new Set(matches.slice(1).map((annotation) => annotation.id));
      state.annotations = state.annotations.filter((annotation) => !mergedIds.has(annotation.id));
    }

    return target;
  }

  function rangesTouchOrOverlap(first, second) {
    return first.start <= second.end && second.start <= first.end;
  }

  function updateAnnotationSelector(annotation, pageText, start, end) {
    annotation.exact = pageText.slice(start, end);
    annotation.position = { start, end };
    annotation.prefix = pageText.slice(Math.max(0, start - CONTEXT_LENGTH), start);
    annotation.suffix = pageText.slice(end, end + CONTEXT_LENGTH);
  }

  function defaultColorFor(type) {
    const baseType = getBaseAnnotationType(type);
    if (baseType === "underline") {
      return "#1f8a70";
    }
    if (baseType === "strike") {
      return "#c2410c";
    }
    if (baseType === "textbox") {
      return "#2563eb";
    }
    return "#ffd54f";
  }

  function buildSelector(range) {
    const textNodes = collectTextNodes();
    const pageText = textNodes.map((entry) => entry.node.nodeValue).join("");
    const selectedParts = getSelectedTextParts(range, textNodes);
    if (!selectedParts.length) {
      return null;
    }

    let start = selectedParts[0].start;
    let end = selectedParts[selectedParts.length - 1].end;
    while (start < end && /\s/.test(pageText[start])) {
      start += 1;
    }
    while (end > start && /\s/.test(pageText[end - 1])) {
      end -= 1;
    }
    if (start >= end) {
      return null;
    }

    return {
      exact: pageText.slice(start, end),
      pageText,
      position: { start, end },
      prefix: pageText.slice(Math.max(0, start - CONTEXT_LENGTH), start),
      suffix: pageText.slice(end, end + CONTEXT_LENGTH)
    };
  }

  function getSelectedTextParts(range, textNodes) {
    const parts = [];

    for (const entry of textNodes) {
      const offsets = getSelectedTextNodeOffsets(range, entry.node);
      if (!offsets || offsets.start === offsets.end) {
        continue;
      }
      parts.push({
        start: entry.start + offsets.start,
        end: entry.start + offsets.end
      });
    }

    return parts;
  }

  function getSelectedTextNodeOffsets(selectionRange, node) {
    if (!selectionRange.intersectsNode(node)) {
      return null;
    }

    let start = 0;
    let end = node.nodeValue.length;
    if (selectionRange.startContainer === node) {
      start = selectionRange.startOffset;
    }
    if (selectionRange.endContainer === node) {
      end = selectionRange.endOffset;
    }

    return {
      start: clamp(start, 0, node.nodeValue.length),
      end: clamp(end, 0, node.nodeValue.length)
    };
  }

  function collectTextNodes() {
    const nodes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        if (isInsideWebEditer(node) || isInsideIgnoredElement(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let offset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      nodes.push({ node, start: offset, end: offset + node.nodeValue.length });
      offset += node.nodeValue.length;
    }
    return nodes;
  }

  function isInsideWebEditer(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return Boolean(element?.closest("[data-web-editer-ui='true'], .web-editer-note-box, .web-editer-popnote, .web-editer-note-editor"));
  }

  function isActiveElementInsideWebEditer() {
    return Boolean(document.activeElement && isInsideWebEditer(document.activeElement));
  }

  function isInsideIgnoredElement(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return Boolean(element?.closest("script, style, textarea, input, select, option, button, audio, video, iframe, object, embed, noscript, canvas, svg, [contenteditable='true']"));
  }

  function renderAnnotations() {
    clearRenderedAnnotations();
    if (!state.annotations.length) {
      return;
    }

    const textNodes = collectTextNodes();
    const pageText = textNodes.map((entry) => entry.node.nodeValue).join("");
    const ranges = [];

    for (const annotation of state.annotations) {
      const match = findMatch(annotation, pageText);
      if (!match) {
        continue;
      }
      ranges.push({ annotation, start: match.start, end: match.end });
    }

    const segments = buildRenderSegments(ranges, textNodes);
    segments
      .sort((a, b) => b.start - a.start || b.end - a.end)
      .forEach(({ annotations, boundary }) => wrapAnnotationStack(annotations, boundary));

    renderTextboxNoteBoxes(ranges);
  }

  function clearRenderedAnnotations() {
    removePopnote();
    closeNoteEditor();
    document.querySelectorAll(`.${MARK_CLASS}`).forEach((mark) => {
      const parent = mark.parentNode;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      mark.remove();
      parent.normalize();
    });
    document.querySelectorAll(".web-editer-note-box").forEach((box) => box.remove());
  }

  function findMatch(annotation, pageText) {
    if (!annotation.exact) {
      return null;
    }

    const exact = annotation.exact;
    const candidates = [];
    let index = pageText.indexOf(exact);
    while (index !== -1) {
      candidates.push({ start: index, end: index + exact.length });
      index = pageText.indexOf(exact, index + Math.max(1, exact.length));
    }

    if (!candidates.length) {
      return null;
    }

    const preferred = annotation.position;
    candidates.sort((a, b) => scoreMatch(annotation, pageText, b, preferred) - scoreMatch(annotation, pageText, a, preferred));
    return candidates[0];
  }

  function buildRenderSegments(ranges, textNodes) {
    const points = Array.from(new Set(ranges.flatMap((range) => [range.start, range.end]))).sort((a, b) => a - b);
    const segments = [];

    for (let index = 0; index < points.length - 1; index += 1) {
      const start = points[index];
      const end = points[index + 1];
      if (start === end) {
        continue;
      }

      const annotations = ranges
        .filter((range) => range.start <= start && range.end >= end)
        .sort((a, b) => getAnnotationRenderPriority(a.annotation.type) - getAnnotationRenderPriority(b.annotation.type))
        .map((range) => range.annotation);

      if (!annotations.length) {
        continue;
      }

      const boundary = resolveBoundary(textNodes, start, end);
      if (boundary) {
        segments.push({ annotations, boundary, start, end });
      }
    }

    return segments;
  }

  function getAnnotationRenderPriority(type) {
    const baseType = getBaseAnnotationType(type);
    const priorities = {
      highlight: 10,
      underline: 20,
      strike: 30,
      textbox: 40
    };
    return priorities[baseType] || 100;
  }

  function scoreMatch(annotation, pageText, candidate, preferred) {
    let score = 0;
    if (annotation.prefix && pageText.slice(Math.max(0, candidate.start - annotation.prefix.length), candidate.start) === annotation.prefix) {
      score += 100;
    }
    if (annotation.suffix && pageText.slice(candidate.end, candidate.end + annotation.suffix.length) === annotation.suffix) {
      score += 100;
    }
    if (preferred && Number.isFinite(preferred.start)) {
      score -= Math.abs(candidate.start - preferred.start) / 1000;
    }
    return score;
  }

  function resolveBoundary(textNodes, start, end) {
    let startNode = null;
    let endNode = null;
    let startOffset = 0;
    let endOffset = 0;

    for (const entry of textNodes) {
      if (!startNode && start >= entry.start && start <= entry.end) {
        startNode = entry.node;
        startOffset = start - entry.start;
      }
      if (!endNode && end >= entry.start && end <= entry.end) {
        endNode = entry.node;
        endOffset = end - entry.start;
      }
      if (startNode && endNode) {
        break;
      }
    }

    if (!startNode || !endNode) {
      return null;
    }

    return { startNode, startOffset, endNode, endOffset };
  }

  function wrapAnnotationStack(annotations, boundary) {
    const range = document.createRange();
    range.setStart(boundary.startNode, boundary.startOffset);
    range.setEnd(boundary.endNode, boundary.endOffset);

    if (range.collapsed) {
      return;
    }

    let content = range.extractContents();
    for (const annotation of annotations) {
      const mark = createMarkElement(annotation);
      mark.append(content);
      content = mark;
    }

    range.insertNode(content);
  }

  function createMarkElement(annotation) {
    const mark = document.createElement("span");
    mark.className = `${MARK_CLASS} web-editer-mark-${toClassName(annotation.type)}`;
    mark.dataset.webEditerId = annotation.id;
    mark.style.setProperty("--web-editer-color", annotation.color || defaultColorFor(annotation.type));
    mark.title = annotation.note || TOOL_TYPES[annotation.type] || "\u6279\u6ce8";

    mark.addEventListener("mouseenter", () => showPopnote(annotation, mark));
    mark.addEventListener("mouseleave", removePopnote);
    mark.addEventListener("click", (event) => {
      if (event.button !== 0) {
        return;
      }
      if (isTextNoteType(annotation.type)) {
        event.preventDefault();
        event.stopPropagation();
        openNoteEditor(annotation, mark);
      }
    });

    return mark;
  }

  function renderTextboxNoteBoxes(ranges) {
    for (const { annotation } of ranges) {
      if (annotation.type === "textbox") {
        const marks = Array.from(document.querySelectorAll(`[data-web-editer-id="${CSS.escape(annotation.id)}"]`));
        const mark = marks[marks.length - 1];
        if (!mark) {
          continue;
        }

        const box = document.createElement("span");
        box.className = "web-editer-note-box";
        box.dataset.webEditerUi = "true";
        box.textContent = annotation.note || "\u70b9\u51fb\u6587\u672c\u6846\u8f93\u5165\u6279\u6ce8";
        box.style.setProperty("--web-editer-color", annotation.color || "#2563eb");
        box.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          openNoteEditor(annotation, box);
        });
        mark.after(box);
      }
    }
  }

  function toClassName(type) {
    return type.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
  }

  function getBaseAnnotationType(type) {
    return BASE_TYPE_BY_NOTE[type] || type;
  }

  function isTextNoteType(type) {
    return Boolean(NOTE_TYPE_BY_BASE[type] || BASE_TYPE_BY_NOTE[type]);
  }

  function getNoteEditorLabel(type) {
    const baseType = getBaseAnnotationType(type);
    if (baseType === "textbox") {
      return "\u6587\u672c\u6846\u6279\u6ce8";
    }
    return TOOL_TYPES[NOTE_TYPE_BY_BASE[baseType]] || "\u6279\u6ce8";
  }

  function showPopnote(annotation, anchor) {
    if (!annotation.note || annotation.type === "textbox" || state.noteEditor) {
      return;
    }
    removePopnote();
    const rect = anchor.getBoundingClientRect();
    const popnote = document.createElement("div");
    popnote.className = "web-editer-popnote";
    popnote.dataset.webEditerUi = "true";
    popnote.textContent = annotation.note;
    document.body.append(popnote);
    const top = Math.max(8, window.scrollY + rect.top - popnote.offsetHeight - 8);
    const left = Math.min(window.scrollX + rect.left, window.scrollX + window.innerWidth - popnote.offsetWidth - 12);
    popnote.style.top = `${top}px`;
    popnote.style.left = `${Math.max(8, left)}px`;
    state.popnote = popnote;
  }

  function removePopnote() {
    if (state.popnote) {
      state.popnote.remove();
      state.popnote = null;
    }
  }

  function openNoteEditor(annotation, anchor) {
    closeNoteEditor();
    removePopnote();
    hideSelectionUi();

    const editor = document.createElement("form");
    editor.className = "web-editer-note-editor";
    editor.dataset.webEditerUi = "true";
    editor.innerHTML = `
      <label class="web-editer-note-editor-label">${getNoteEditorLabel(annotation.type)}</label>
      <textarea rows="3" placeholder="\u8f93\u5165\u6279\u6ce8\u5185\u5bb9"></textarea>
      <div class="web-editer-note-editor-actions">
        <button type="submit">\u4fdd\u5b58</button>
        <button type="button" data-action="cancel">\u53d6\u6d88</button>
      </div>
    `;

    const textarea = editor.querySelector("textarea");
    textarea.value = annotation.note || "";
    editor.addEventListener("submit", async (event) => {
      event.preventDefault();
      await saveAnnotationNote(annotation.id, textarea.value.trim());
    });
    editor.querySelector("[data-action='cancel']").addEventListener("click", closeNoteEditor);

    document.body.append(editor);
    positionNoteEditor(editor, anchor);
    state.noteEditor = editor;
    textarea.focus();
    textarea.select();
  }

  function positionNoteEditor(editor, anchor) {
    const rect = anchor.getBoundingClientRect();
    const top = window.scrollY + rect.bottom + 8;
    const left = clamp(window.scrollX + rect.left, 8, window.scrollX + window.innerWidth - 328);
    editor.style.top = `${top}px`;
    editor.style.left = `${left}px`;
  }

  function closeNoteEditor() {
    if (state.noteEditor) {
      state.noteEditor.remove();
      state.noteEditor = null;
    }
  }

  async function saveAnnotationNote(id, note) {
    const annotation = state.annotations.find((entry) => entry.id === id);
    if (!annotation) {
      closeNoteEditor();
      return;
    }

    const previousNote = annotation.note || "";
    annotation.note = note;
    annotation.updatedAt = new Date().toISOString();
    if (isTextNoteType(annotation.type)) {
      const baseType = getBaseAnnotationType(annotation.type);
      annotation.type = note ? NOTE_TYPE_BY_BASE[baseType] : baseType;
    }
    if (!mergeInitialNoteIntoCreateHistory(annotation, previousNote, note)) {
      pushHistory("update", annotation);
    }
    await savePageData();
    renderAnnotations();
    renderHistory();
  }

  function pushHistory(action, annotation) {
    state.history.unshift({
      action,
      annotationId: annotation.id,
      at: new Date().toISOString(),
      color: annotation.color,
      exact: annotation.exact,
      note: annotation.note,
      type: annotation.type
    });
    if (state.history.length > HISTORY_LIMIT) {
      state.history.length = HISTORY_LIMIT;
    }
  }

  function mergeInitialNoteIntoCreateHistory(annotation, previousNote, note) {
    if (previousNote || !note) {
      return false;
    }

    const item = state.history.find((entry) => entry.annotationId === annotation.id && entry.action === "create");
    if (!item || item.note) {
      return false;
    }

    item.at = new Date().toISOString();
    item.color = annotation.color;
    item.exact = annotation.exact;
    item.note = annotation.note;
    item.type = annotation.type;
    return true;
  }

  function openHistory() {
    ensureHistoryPanel();
    renderHistory();
    state.historyPanel.classList.add("is-open");
  }

  function closeHistory() {
    if (state.historyPanel) {
      state.historyPanel.classList.remove("is-open");
    }
  }

  function ensureHistoryPanel() {
    if (state.historyPanel) {
      return state.historyPanel;
    }

    const panel = document.createElement("aside");
    panel.className = "web-editer-history-panel";
    panel.dataset.webEditerUi = "true";
    panel.innerHTML = `
      <div class="web-editer-history-head">
        <strong>\u6279\u6ce8\u5386\u53f2</strong>
        <button class="web-editer-close" type="button" title="\u5173\u95ed">x</button>
      </div>
      <div class="web-editer-history-list"></div>
    `;
    panel.querySelector(".web-editer-close").addEventListener("click", closeHistory);
    document.body.append(panel);
    state.historyPanel = panel;
    return panel;
  }

  function renderHistory() {
    if (!state.historyPanel) {
      return;
    }

    const list = state.historyPanel.querySelector(".web-editer-history-list");
    list.textContent = "";

    if (!state.history.length) {
      const empty = document.createElement("div");
      empty.className = "web-editer-history-item";
      empty.textContent = "\u6682\u65e0\u6279\u6ce8\u5386\u53f2";
      list.append(empty);
      return;
    }

    for (const item of state.history) {
      const annotation = state.annotations.find((entry) => entry.id === item.annotationId);
      const row = document.createElement("article");
      row.className = "web-editer-history-item";
      row.innerHTML = `
        <div class="web-editer-history-meta">
          <span>${escapeHtml(formatHistoryLabel(item))}</span>
          <time>${escapeHtml(formatTime(item.at))}</time>
        </div>
        <div class="web-editer-history-text"></div>
        <div class="web-editer-history-actions"></div>
      `;
      row.querySelector(".web-editer-history-text").textContent = buildHistoryText(item);
      const actions = row.querySelector(".web-editer-history-actions");

      if (annotation) {
        const locate = document.createElement("button");
        locate.type = "button";
        locate.textContent = "\u5b9a\u4f4d";
        locate.addEventListener("click", () => locateAnnotation(annotation.id));
        actions.append(locate);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "danger";
        remove.textContent = "\u5220\u9664";
        remove.addEventListener("click", () => deleteAnnotation(annotation.id));
        actions.append(remove);
      }

      list.append(row);
    }
  }

  function formatHistoryLabel(item) {
    const actionLabels = {
      create: "\u521b\u5efa",
      delete: "\u5220\u9664",
      update: "\u66f4\u65b0"
    };
    return `${actionLabels[item.action] || "\u8bb0\u5f55"} · ${TOOL_TYPES[item.type] || "\u6279\u6ce8"}`;
  }

  function buildHistoryText(item) {
    const text = truncate(item.exact || "", 120);
    const note = item.note ? ` / ${truncate(item.note, 80)}` : "";
    return `${text}${note}`;
  }

  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    return date.toLocaleString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      month: "2-digit",
      day: "2-digit"
    });
  }

  function truncate(text, maxLength) {
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function locateAnnotation(id) {
    const mark = findRenderedMark(id);
    if (!mark) {
      return;
    }
    mark.scrollIntoView({ behavior: "smooth", block: "center" });
    mark.animate(
      [
        { outline: "3px solid rgba(31, 138, 112, 0)" },
        { outline: "3px solid rgba(31, 138, 112, 0.9)" },
        { outline: "3px solid rgba(31, 138, 112, 0)" }
      ],
      { duration: 1300, iterations: 1 }
    );
  }

  function findRenderedMark(id) {
    return document.querySelector(`[data-web-editer-id="${CSS.escape(id)}"]`);
  }

  async function deleteAnnotation(id) {
    const index = state.annotations.findIndex((entry) => entry.id === id);
    if (index === -1) {
      return;
    }

    const [annotation] = state.annotations.splice(index, 1);
    pushHistory("delete", annotation);
    await savePageData();
    renderAnnotations();
    renderHistory();
  }

  async function clearPage() {
    for (const annotation of state.annotations) {
      pushHistory("delete", annotation);
    }
    state.annotations = [];
    await savePageData();
    renderAnnotations();
    renderHistory();
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }
})();
