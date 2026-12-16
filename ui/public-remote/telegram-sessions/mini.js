(() => {
  const app = window.Telegram?.WebApp;
  const status = document.getElementById('status');
  const list = document.getElementById('sessions');
  const more = document.getElementById('more');
  const pickerPages = document.getElementById('picker-pages');
  const previousPage = document.getElementById('previous-page');
  const retryPicker = document.getElementById('retry-picker');
  const pickerView = document.getElementById('picker');
  const workspace = document.getElementById('workspace');
  const historyScroll = document.getElementById('history-scroll');
  const syncWorkspaceHeight = () => {
    const height = window.visualViewport?.height || window.innerHeight;
    workspace.style.setProperty('--workspace-height', `${Math.floor(height)}px`);
  };
  syncWorkspaceHeight();
  window.visualViewport?.addEventListener('resize', syncWorkspaceHeight);
  window.addEventListener('resize', syncWorkspaceHeight);
  const conversation = document.getElementById('conversation');
  const conversationTitle = document.getElementById('conversation-title');
  const conversationStatus = document.getElementById('conversation-status');
  const messages = document.getElementById('messages');
  const back = document.getElementById('back');
  const older = document.getElementById('older');
  const refreshHistory = document.getElementById('refresh-history');
  const historyMode = document.getElementById('history-mode');
  const conversationFooter = document.getElementById('conversation-footer');
  const select = document.getElementById('choose');
  const composer = document.getElementById('composer');
  const input = document.getElementById('message');
  const send = document.getElementById('send');
  const askStatus = document.getElementById('ask-status');
  const composeStatus = document.getElementById('compose-status');
  const gallery = document.getElementById('gallery');
  const galleryPhoto = document.getElementById('gallery-photo');
  const galleryCount = document.getElementById('gallery-count');
  const galleryName = document.getElementById('gallery-name');
  const gallerySave = document.getElementById('gallery-save');
  const galleryPrev = document.getElementById('gallery-prev');
  const galleryNext = document.getElementById('gallery-next');
  const galleryClose = document.getElementById('gallery-close');
  const galleryZoom = document.getElementById('gallery-zoom');
  const zoomIn = document.getElementById('zoom-in');
  const zoomOut = document.getElementById('zoom-out');
  const fileCatalog = document.getElementById('file-catalog');
  const filesButton = document.getElementById('open-files');
  const filesContent = document.getElementById('files-content');
  const shareSheet = document.getElementById('share-fallback');
  const shareText = document.getElementById('share-text');
  const shareCopy = document.getElementById('share-copy');
  const shareNote = document.getElementById('share-note');
  const fullscreenToggle = document.getElementById('fullscreen');
  const english = {
    title: 'Sessions',
    outside: 'Open the Console from your paired Telegram bot.',
    computer: 'Computer',
    ready: 'Choose a session for your next task.',
    expired: 'This list has expired. Send /open again.',
    more: 'Next sessions',
    previousPage: 'Previous sessions',
    sessionPages: 'Session pages',
    browse: 'Open a session to see its messages and files.',
    sending: 'Sending…',
    latest: 'Latest messages',
    historyOnly: 'Read-only history',
    list: 'Running sessions',
    failed: 'Could not send your selection. Try again.',
    loading: 'Loading active sessions…',
    empty: 'There are no active sessions.',
    unavailable: 'Could not load sessions.',
    unauthorized: 'Send /menu and open the session picker again.',
    draft: 'Confirm or cancel the current task first.',
    back: "\u2190 Sessions",
    select: "Choose session",
    historyLoading: "Loading messages\u2026",
    historyEmpty: "This session has no messages yet.",
    historyFailure: "Could not load messages.",
    earlier: "Older messages",
    user: "You",
    assistant: "Assistant",
    image: "Loading image\u2026",
    video: "Loading video\u2026",
    mediaFailure: "Could not load the file",
    retry: "Try again",
    message: "Message",
    send: "Send to session",
    askStatus: "Status",
    subagents: "Subagents",
    longestActive: "Longest observed subagent activity",
    lessThanMinute: "<1 min",
    minute: "min",
    hour: "h",
    tooLong: "The message exceeds Telegram\u2019s limit. Shorten it and try again.",
    sendError: "Could not send the message. Try again.",
    share: "Forward message",
    shareFallback: "Copy the message and paste it into a Telegram chat.",
    copy: "Copy",
    copied: "Copied",
    copyMessage: "Copy message text",
    selectToCopy: "Select the text and use Copy.",
    technical: "Technical details",
    fileReference: "File reference",
    outputFile: "Output file",
    copyPath: "Copy path",
    copyAddress: "Copy address",
    localSite: "Opens on the computer running the site",
    privateSite: "Requires access to the local network",
    shareClean: "Copy the message without local addresses or file paths.",
    gallery: "File preview",
    files: "Session files",
    filesLoading: "Loading file list…",
    filesEmpty: "This session has no shared files yet.",
    legacyFiles: "Showing recent images and videos. Update Caprock on the session's computer for the full list and sizes.",
    download: "Download",
    downloading: "Preparing download…",
    preview: "Preview",
    mediaTab: "Media",
    filesTab: "Files",
    browserSave: "Save through browser",
    browserDownloads: "Your browser handles the destination. Check its Downloads.",
    telegramSave: "Confirm the download in Telegram.",
    telegramDownloads: "Download accepted. Check Telegram's downloads.",
    cancelledDownload: "Download cancelled.",
    previewLoading: "Opening preview…",
    previewUnavailable: "Preview unavailable. You can still download the original.",
    documentText: "Document text preview",
    pdfPreviewNote: "If the PDF is blank in this Telegram client, save the original.",
    openWith: "Open in app",
    chooseApp: "Choose an app",
    chooseAppNote: "Choose an app in the system menu.",
    openFailed: "This client could not open the system menu. You can still download the file.",
    saveInFolder: "Save to folder",
    savedInFolder: "Saved in the folder you chose.",
    saveFailed: "Could not save the file. Try Download.",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    close: "Close",
    previous: "Previous file",
    next: "Next file",
    failShare: "Could not open Telegram sharing.",
    fullscreen: 'Open fullscreen',
    exitFullscreen: 'Exit fullscreen',
  };
  const russian = {
    title: "Сессии",
    outside: "\u041e\u0442\u043a\u0440\u043e\u0439 \u00ab\u041f\u0443\u043b\u044c\u0442\u00bb \u0432 \u043b\u0438\u0447\u043d\u043e\u043c \u0447\u0430\u0442\u0435 \u0441 \u0431\u043e\u0442\u043e\u043c.",
    computer: "\u041a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440",
    ready: "\u0412\u044b\u0431\u0435\u0440\u0438 \u0441\u0435\u0441\u0441\u0438\u044e \u0434\u043b\u044f \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0435\u0433\u043e \u0437\u0430\u0434\u0430\u043d\u0438\u044f.",
    expired: "\u0421\u043f\u0438\u0441\u043e\u043a \u0443\u0441\u0442\u0430\u0440\u0435\u043b. \u041e\u0442\u043f\u0440\u0430\u0432\u044c /open \u0435\u0449\u0451 \u0440\u0430\u0437.",
    more: "\u0421\u043b\u0435\u0434\u0443\u044e\u0449\u0438\u0435 \u0441\u0435\u0441\u0441\u0438\u0438",
    previousPage: "\u041f\u0440\u0435\u0434\u044b\u0434\u0443\u0449\u0438\u0435 \u0441\u0435\u0441\u0441\u0438\u0438",
    sessionPages: "\u0421\u0442\u0440\u0430\u043d\u0438\u0446\u044b \u0441\u043f\u0438\u0441\u043a\u0430 \u0441\u0435\u0441\u0441\u0438\u0439",
    browse: "\u041e\u0442\u043a\u0440\u043e\u0439\u0442\u0435 \u0441\u0435\u0441\u0441\u0438\u044e, \u0447\u0442\u043e\u0431\u044b \u043f\u043e\u0441\u043c\u043e\u0442\u0440\u0435\u0442\u044c \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f \u0438 \u0444\u0430\u0439\u043b\u044b.",
    sending: "\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u044f\u044e\u2026",
    latest: "\u041f\u043e\u0441\u043b\u0435\u0434\u043d\u0438\u0435 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f",
    historyOnly: "\u0418\u0441\u0442\u043e\u0440\u0438\u044f \u0434\u043b\u044f \u0447\u0442\u0435\u043d\u0438\u044f",
    list: "\u0410\u043a\u0442\u0438\u0432\u043d\u044b\u0435 \u0441\u0435\u0441\u0441\u0438\u0438",
    failed: "\u0412\u044b\u0431\u043e\u0440 \u043d\u0435 \u043e\u0442\u043f\u0440\u0430\u0432\u0438\u043b\u0441\u044f. \u041f\u043e\u043f\u0440\u043e\u0431\u0443\u0439 \u0435\u0449\u0451 \u0440\u0430\u0437.",
    loading: "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044e \u0430\u043a\u0442\u0438\u0432\u043d\u044b\u0435 \u0441\u0435\u0441\u0441\u0438\u0438…",
    empty: "\u0410\u043a\u0442\u0438\u0432\u043d\u044b\u0445 \u0441\u0435\u0441\u0441\u0438\u0439 \u043d\u0435\u0442.",
    unavailable: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0441\u0435\u0441\u0441\u0438\u0438.",
    unauthorized: "\u041e\u0442\u043a\u0440\u043e\u0439 \u043c\u0435\u043d\u044e \u043a\u043e\u043c\u0430\u043d\u0434\u043e\u0439 /menu \u0438 \u0441\u043d\u043e\u0432\u0430 \u043d\u0430\u0436\u043c\u0438 «\u0412\u044b\u0431\u0440\u0430\u0442\u044c \u0441\u0435\u0441\u0441\u0438\u044e».",
    draft: "\u0421\u043d\u0430\u0447\u0430\u043b\u0430 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0434\u0438 \u0438\u043b\u0438 \u043e\u0442\u043c\u0435\u043d\u0438 \u0442\u0435\u043a\u0443\u0449\u0435\u0435 \u0437\u0430\u0434\u0430\u043d\u0438\u0435.",
  };

  Object.assign(russian, {
    askStatus: "\u0421\u0442\u0430\u0442\u0443\u0441",
    subagents: "\u0421\u0443\u0431\u0430\u0433\u0435\u043d\u0442\u044b",
    longestActive: "\u0412\u0440\u0435\u043c\u044f \u0440\u0430\u0431\u043e\u0442\u044b \u0441\u0443\u0431\u0430\u0433\u0435\u043d\u0442\u0430 \u0441 \u0441\u0430\u043c\u043e\u0439 \u0440\u0430\u043d\u043d\u0435\u0439 \u0430\u043a\u0442\u0438\u0432\u043d\u043e\u0441\u0442\u044c\u044e",
    lessThanMinute: "<1 \u043c\u0438\u043d",
    minute: "\u043c\u0438\u043d",
    hour: "\u0447",
    back: "\u2190 \u0421\u0435\u0441\u0441\u0438\u0438",
    select: "\u0412\u044b\u0431\u0440\u0430\u0442\u044c \u0441\u0435\u0441\u0441\u0438\u044e",
    historyLoading: "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044e \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f\u2026",
    historyEmpty: "\u0412 \u044d\u0442\u043e\u0439 \u0441\u0435\u0441\u0441\u0438\u0438 \u043f\u043e\u043a\u0430 \u043d\u0435\u0442 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0439.",
    historyFailure: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f.",
    earlier: "\u041f\u0440\u0435\u0434\u044b\u0434\u0443\u0449\u0438\u0435 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f",
    user: "\u0412\u044b",
    assistant: "\u0410\u0441\u0441\u0438\u0441\u0442\u0435\u043d\u0442",
    image: "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044e \u0438\u0437\u043e\u0431\u0440\u0430\u0436\u0435\u043d\u0438\u0435\u2026",
    video: "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044e \u0432\u0438\u0434\u0435\u043e\u2026",
    mediaFailure: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0444\u0430\u0439\u043b",
    retry: "\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u044c",
    message: "\u0421\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435",
    send: "\u041e\u0442\u043f\u0440\u0430\u0432\u0438\u0442\u044c \u0432 \u0441\u0435\u0441\u0441\u0438\u044e",
    tooLong: "\u0421\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435 \u0441\u043b\u0438\u0448\u043a\u043e\u043c \u0434\u043b\u0438\u043d\u043d\u043e\u0435 \u0434\u043b\u044f Telegram. \u0421\u043e\u043a\u0440\u0430\u0442\u0438 \u0435\u0433\u043e \u0438 \u043f\u043e\u043f\u0440\u043e\u0431\u0443\u0439 \u0441\u043d\u043e\u0432\u0430.",
    sendError: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043e\u0442\u043f\u0440\u0430\u0432\u0438\u0442\u044c \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435. \u041f\u043e\u043f\u0440\u043e\u0431\u0443\u0439 \u0435\u0449\u0451 \u0440\u0430\u0437.",
    share: "\u041f\u0435\u0440\u0435\u0441\u043b\u0430\u0442\u044c \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435",
    shareFallback: "\u0421\u043a\u043e\u043f\u0438\u0440\u0443\u0439 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435 \u0438 \u0432\u0441\u0442\u0430\u0432\u044c \u0435\u0433\u043e \u0432 \u043d\u0443\u0436\u043d\u044b\u0439 \u0447\u0430\u0442 Telegram.",
    copy: "\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c",
    copyMessage: "\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c \u0442\u0435\u043a\u0441\u0442 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u044f",
    selectToCopy: "\u0412\u044b\u0434\u0435\u043b\u0438\u0442\u0435 \u0442\u0435\u043a\u0441\u0442 \u0438 \u043d\u0430\u0436\u043c\u0438\u0442\u0435 \u00ab\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c\u00bb.",
    copied: "\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e",
    technical: "\u0422\u0435\u0445\u043d\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0434\u0435\u0442\u0430\u043b\u0438",
    fileReference: "\u0421\u0441\u044b\u043b\u043a\u0430 \u043d\u0430 \u0444\u0430\u0439\u043b",
    outputFile: "\u0424\u0430\u0439\u043b \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442\u0430",
    copyPath: "\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c \u043f\u0443\u0442\u044c",
    copyAddress: "\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c \u0430\u0434\u0440\u0435\u0441",
    localSite: "\u041e\u0442\u043a\u0440\u044b\u0432\u0430\u0435\u0442\u0441\u044f \u043d\u0430 \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440\u0435, \u0433\u0434\u0435 \u0437\u0430\u043f\u0443\u0449\u0435\u043d \u0441\u0430\u0439\u0442",
    privateSite: "\u0422\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044f \u0434\u043e\u0441\u0442\u0443\u043f \u043a \u043b\u043e\u043a\u0430\u043b\u044c\u043d\u043e\u0439 \u0441\u0435\u0442\u0438",
    shareClean: "\u0421\u043a\u043e\u043f\u0438\u0440\u0443\u0439\u0442\u0435 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435 \u0431\u0435\u0437 \u043b\u043e\u043a\u0430\u043b\u044c\u043d\u044b\u0445 \u0430\u0434\u0440\u0435\u0441\u043e\u0432 \u0438 \u043f\u0443\u0442\u0435\u0439 \u043a \u0444\u0430\u0439\u043b\u0430\u043c.",
    gallery: "\u041f\u0440\u0435\u0434\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440 \u0444\u0430\u0439\u043b\u0430",
    files: "\u0424\u0430\u0439\u043b\u044b \u0441\u0435\u0441\u0441\u0438\u0438",
    filesLoading: "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044e \u0441\u043f\u0438\u0441\u043e\u043a \u0444\u0430\u0439\u043b\u043e\u0432\u2026",
    filesEmpty: "\u0412 \u0441\u0435\u0441\u0441\u0438\u0438 \u043f\u043e\u043a\u0430 \u043d\u0435\u0442 \u0444\u0430\u0439\u043b\u043e\u0432.",
    legacyFiles: "\u0414\u043e\u0441\u0442\u0443\u043f\u043d\u044b \u043d\u0435\u0434\u0430\u0432\u043d\u0438\u0435 \u0444\u043e\u0442\u043e \u0438 \u0432\u0438\u0434\u0435\u043e. \u0414\u043b\u044f \u043f\u043e\u043b\u043d\u043e\u0433\u043e \u0441\u043f\u0438\u0441\u043a\u0430 \u0438 \u0440\u0430\u0437\u043c\u0435\u0440\u043e\u0432 \u043e\u0431\u043d\u043e\u0432\u0438\u0442\u0435 Caprock \u043d\u0430 \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440\u0435 \u0441 \u044d\u0442\u043e\u0439 \u0441\u0435\u0441\u0441\u0438\u0435\u0439.",
    download: "\u0421\u043a\u0430\u0447\u0430\u0442\u044c",
    downloading: "\u0413\u043e\u0442\u043e\u0432\u043b\u044e \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0443\u2026",
    preview: "\u041f\u0440\u043e\u0441\u043c\u043e\u0442\u0440",
    mediaTab: "\u041c\u0435\u0434\u0438\u0430",
    filesTab: "\u0424\u0430\u0439\u043b\u044b",
    browserSave: "\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c \u0447\u0435\u0440\u0435\u0437 \u0431\u0440\u0430\u0443\u0437\u0435\u0440",
    browserDownloads: "\u041c\u0435\u0441\u0442\u043e \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u044f\u0435\u0442 \u0431\u0440\u0430\u0443\u0437\u0435\u0440. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u0440\u0430\u0437\u0434\u0435\u043b \u00ab\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0438\u00bb.",
    telegramSave: "\u041f\u043e\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0443 \u0432 Telegram.",
    telegramDownloads: "\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u043f\u0440\u0438\u043d\u044f\u0442\u0430. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u0440\u0430\u0437\u0434\u0435\u043b \u00ab\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0438\u00bb \u0432 Telegram.",
    cancelledDownload: "\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u043e\u0442\u043c\u0435\u043d\u0435\u043d\u0430.",
    previewLoading: "\u041e\u0442\u043a\u0440\u044b\u0432\u0430\u044e \u043f\u0440\u0435\u0434\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440\u2026",
    previewUnavailable: "\u041f\u0440\u0435\u0434\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d. \u041e\u0440\u0438\u0433\u0438\u043d\u0430\u043b \u043c\u043e\u0436\u043d\u043e \u0441\u043a\u0430\u0447\u0430\u0442\u044c.",
    documentText: "\u0422\u0435\u043a\u0441\u0442 \u0434\u043e\u043a\u0443\u043c\u0435\u043d\u0442\u0430",
    pdfPreviewNote: "\u0415\u0441\u043b\u0438 PDF \u043d\u0435 \u043e\u0442\u043e\u0431\u0440\u0430\u0436\u0430\u0435\u0442\u0441\u044f \u0432 Telegram, \u0441\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u0435 \u043e\u0440\u0438\u0433\u0438\u043d\u0430\u043b.",
    openWith: "\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u0432 \u043f\u0440\u0438\u043b\u043e\u0436\u0435\u043d\u0438\u0438",
    chooseApp: "\u0412\u044b\u0431\u0440\u0430\u0442\u044c \u043f\u0440\u0438\u043b\u043e\u0436\u0435\u043d\u0438\u0435",
    chooseAppNote: "\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u043f\u0440\u0438\u043b\u043e\u0436\u0435\u043d\u0438\u0435 \u0432 \u0441\u0438\u0441\u0442\u0435\u043c\u043d\u043e\u043c \u043c\u0435\u043d\u044e.",
    openFailed: "\u042d\u0442\u043e\u0442 \u043a\u043b\u0438\u0435\u043d\u0442 \u043d\u0435 \u043e\u0442\u043a\u0440\u044b\u043b \u0441\u0438\u0441\u0442\u0435\u043c\u043d\u043e\u0435 \u043c\u0435\u043d\u044e. \u0424\u0430\u0439\u043b \u043c\u043e\u0436\u043d\u043e \u0441\u043a\u0430\u0447\u0430\u0442\u044c.",
    saveInFolder: "\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c \u0432 \u043f\u0430\u043f\u043a\u0443",
    savedInFolder: "\u0421\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e \u0432 \u0432\u044b\u0431\u0440\u0430\u043d\u043d\u0443\u044e \u0432\u0430\u043c\u0438 \u043f\u0430\u043f\u043a\u0443.",
    saveFailed: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0441\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c \u0444\u0430\u0439\u043b. \u041f\u043e\u043f\u0440\u043e\u0431\u0443\u0439\u0442\u0435 \u00ab\u0421\u043a\u0430\u0447\u0430\u0442\u044c\u00bb.",
    zoomIn: "\u041f\u0440\u0438\u0431\u043b\u0438\u0437\u0438\u0442\u044c",
    zoomOut: "\u041e\u0442\u0434\u0430\u043b\u0438\u0442\u044c",
    close: "\u0417\u0430\u043a\u0440\u044b\u0442\u044c",
    previous: "\u041f\u0440\u0435\u0434\u044b\u0434\u0443\u0449\u0438\u0439 \u0444\u0430\u0439\u043b",
    next: "\u0421\u043b\u0435\u0434\u0443\u044e\u0449\u0438\u0439 \u0444\u0430\u0439\u043b",
    failShare: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043e\u0442\u043a\u0440\u044b\u0442\u044c \u043f\u0435\u0440\u0435\u0441\u044b\u043b\u043a\u0443 \u0432 Telegram.",
    fullscreen: '\u041d\u0430 \u0432\u0435\u0441\u044c \u044d\u043a\u0440\u0430\u043d',
    exitFullscreen: '\u0412\u044b\u0439\u0442\u0438 \u0438\u0437 \u043f\u043e\u043b\u043d\u043e\u044d\u043a\u0440\u0430\u043d\u043d\u043e\u0433\u043e \u0440\u0435\u0436\u0438\u043c\u0430',
  });

  const hash = new URLSearchParams(location.hash.slice(1));
  const params = new URLSearchParams(location.search);
  const start = app?.initDataUnsafe?.start_param || params.get('tgWebAppStartParam') || '';
  const topic = params.get('topic') || params.get('tgWebAppStartParam') || app?.initDataUnsafe?.start_param || '';
  const topicLaunch = topic.startsWith('nexus_');
  const menuLaunch = params.get('view') === 'menu' || topicLaunch;
  let readOnly = false;
  let topicHistory = false;
  let grant = hash.get('live');
  let picker;
  try {
    const encoded = hash.get('caprock');
    if (encoded) {
      const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), (byte) => byte.charCodeAt(0));
      picker = JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch { picker = null; }
  const locale = picker?.language || params.get('lang') || app?.initDataUnsafe?.user?.language_code || navigator.language;
  const useRussian = /^ru(?:-|$)/i.test(locale || '');
  const copy = useRussian ? russian : english;
  document.documentElement.lang = useRussian ? 'ru' : 'en';
  document.title = copy.title;
  document.getElementById('title').textContent = copy.title;
  more.textContent = copy.more;
  previousPage.textContent = copy.previousPage;
  retryPicker.textContent = copy.retry;
  pickerPages.setAttribute('aria-label', copy.sessionPages);
  list.setAttribute('aria-label', copy.list);
  status.textContent = copy.outside;

  if (!app || app.platform === 'unknown') return;
  const syncTheme = () => {
    if (app.colorScheme === 'light' || app.colorScheme === 'dark') {
      document.documentElement.dataset.theme = app.colorScheme;
      const surface = app.colorScheme === 'dark' ? '#191917' : '#eeece8';
      if (app.isVersionAtLeast?.('8.0')) {
        app.setHeaderColor?.(surface);
        app.setBottomBarColor?.(surface);
        app.setBackgroundColor?.(surface);
      }
    }
  };
  syncTheme();
  app.onEvent?.('themeChanged', syncTheme);
  app.ready();
  if (fullscreenToggle && typeof app.requestFullscreen === 'function' && app.isVersionAtLeast?.('8.0')) {
    const syncFullscreen = () => {
      const label = app.isFullscreen ? copy.exitFullscreen : copy.fullscreen;
      fullscreenToggle.title = label;
      fullscreenToggle.setAttribute('aria-label', label);
      fullscreenToggle.setAttribute('aria-pressed', String(Boolean(app.isFullscreen)));
    };
    const enterFullscreen = () => {
      try { app.requestFullscreen(); } catch { app.expand?.(); }
    };
    fullscreenToggle.hidden = false;
    fullscreenToggle.onclick = () => app.isFullscreen ? app.exitFullscreen() : enterFullscreen();
    app.onEvent?.('fullscreenChanged', syncFullscreen);
    app.onEvent?.('fullscreenFailed', () => app.expand?.());
    syncFullscreen();
  }

  const row = document.getElementById('row');
  const computerGroup = document.getElementById('computer-group');
  const states = new Map([
    ['active', ['Active', 'active']],
    ['working', ['Working', 'working']],
    ['waiting for approval', ['Approval', 'approval']],
    ['waiting for answer', ['Question', 'question']],
    ['ready', ['Ready', 'ready']],
    ['interrupted', ['Interrupted', 'interrupted']],
    ['open', ['Open', 'open']],
    ['idle', ['Idle', 'idle']],
  ]);
  const russianStates = {
    active: "\u0410\u043a\u0442\u0438\u0432\u043d\u0430", working: "\u0412 \u0440\u0430\u0431\u043e\u0442\u0435", approval: "\u041d\u0443\u0436\u043d\u043e \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043d\u0438\u0435",
    question: "\u0416\u0434\u0451\u0442 \u043e\u0442\u0432\u0435\u0442\u0430", ready: "\u0413\u043e\u0442\u043e\u0432\u0430", interrupted: "\u041f\u0440\u0435\u0440\u0432\u0430\u043d\u0430",
    open: "\u041e\u0442\u043a\u0440\u044b\u0442\u0430", idle: "\u0421\u0432\u043e\u0431\u043e\u0434\u043d\u0430",
  };
  function showState(session, badge, detail, grouped = false) {
    const [label, tone] = states.get(session.status) || states.get('open');
    badge.lang = document.documentElement.lang;
    badge.textContent = useRussian ? russianStates[tone] : label;
    badge.dataset.tone = tone;
    badge.title = badge.textContent;
    detail.textContent = grouped ? (session.project === session.title ? '' : session.project || '') :
      session.detail || [session.computer, session.project].filter(Boolean).join(' · ');
    detail.title = detail.textContent;
  }
  function showAgents(session, item) {
    const label = item.querySelector('.session-agents');
    const name = label?.querySelector('.agent-name');
    if (!name) return;
    const agent = session.agent || '';
    name.textContent = agent;
    name.hidden = !agent;
    const family = session.agent_key || ({ Codex: 'codex', 'Claude Code': 'claude' })[agent];
    const mark = family === 'codex' || family === 'claude' ? family : 'default';
    const icon = item.querySelector('.session-icon');
    icon.dataset.agent = mark;
    for (const glyph of icon.querySelectorAll('[data-mark]')) {
      glyph.toggleAttribute('hidden', glyph.dataset.mark !== mark);
    }
    const subagents = label.querySelector('.subagent-pill');
    subagents.hidden = !(session.subagents > 0);
    label.hidden = !agent && subagents.hidden;
    if (subagents.hidden) return;
    const parts = [copy.subagents + ' ' + session.subagents];
    if (session.subagents_since > 0) {
      const minutes = Math.max(0, Math.floor((Date.now() - session.subagents_since) / 60000));
      const hours = Math.floor(minutes / 60), remainder = minutes % 60;
      const duration = hours ? hours + ' ' + copy.hour + (remainder ? ' ' + remainder + ' ' + copy.minute : '') :
        minutes ? minutes + ' ' + copy.minute : copy.lessThanMinute;
      parts.push(duration);
      subagents.title = copy.longestActive + ' · ' + duration;
    }
    label.querySelector('.subagent-copy').textContent = parts.join(' · ');
  }
  function hostRows(session, groups) {
    if (!computerGroup || !session.group) return list;
    if (!groups.has(session.group)) {
      const group = computerGroup.content.cloneNode(true);
      const name = group.querySelector('.computer-name');
      name.textContent = session.computer || copy.computer;
      name.title = name.textContent;
      const rows = group.querySelector('.computer-sessions');
      rows.setAttribute('aria-label', name.textContent);
      groups.set(session.group, { rows, count: group.querySelector('.computer-count') });
      list.append(group);
    }
    const group = groups.get(session.group);
    group.count.textContent = group.rows.children.length + 1;
    return group.rows;
  }
  let reading, viewing, voiceLabel;
  let dispatching = false;
  const drafts = new WeakMap();
  const date = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
  back.textContent = copy.back;
  select.textContent = copy.select;
  back.onclick = closeConversation;
  app.BackButton?.onClick?.(() => {
    if (gallery.open) gallery.close();
    else if (fileCatalog.open) fileCatalog.close();
    else if (shareSheet.open) shareSheet.close();
    else closeConversation();
  });
  input.placeholder = copy.message;
  input.setAttribute('aria-label', copy.message);
  send.setAttribute('aria-label', copy.send);
  if (askStatus) {
    askStatus.title = copy.askStatus;
    askStatus.setAttribute('aria-label', copy.askStatus);
    askStatus.onclick = () => reading?.submit('', true);
  }
  function updateComposer() {
    send.disabled = dispatching || !input.value.trim();
    askStatus.disabled = select.disabled = dispatching;
    input.readOnly = dispatching;
  }
  input.oninput = () => {
    if (reading) drafts.set(reading.session, input.value);
    updateComposer();
  };
  composer.onsubmit = (event) => {
    event.preventDefault();
    if (!send.disabled) reading?.submit(input.value.trim());
  };
  gallery.setAttribute('aria-label', copy.gallery);
  galleryClose.setAttribute('aria-label', copy.close);
  galleryClose.onclick = () => gallery.close();
  galleryPrev.setAttribute('aria-label', copy.previous);
  galleryNext.setAttribute('aria-label', copy.next);
  galleryPrev.onclick = () => movePhoto(-1);
  galleryNext.onclick = () => movePhoto(1);
  zoomIn.setAttribute('aria-label', copy.zoomIn);
  zoomOut.setAttribute('aria-label', copy.zoomOut);
  zoomIn.onclick = () => setZoom(viewing.zoom + 0.5);
  zoomOut.onclick = () => setZoom(viewing.zoom - 0.5);
  filesButton.setAttribute('aria-label', copy.files);
  filesButton.title = copy.files;
  document.getElementById('files-action-label').textContent = useRussian ? 'Файлы' : 'Files';
  historyScroll.setAttribute('aria-label', useRussian ? 'История сессии' : 'Session history');
  filesButton.onclick = () => openFiles(reading);
  document.getElementById('files-title').textContent = copy.files;
  fileCatalog.setAttribute('aria-label', copy.files);
  const filesClose = document.getElementById('files-close');
  filesClose.setAttribute('aria-label', copy.close);
  filesClose.onclick = () => fileCatalog.close();
  gallery.onkeydown = (event) => {
    if (event.key === 'ArrowLeft') movePhoto(-1);
    if (event.key === 'ArrowRight') movePhoto(1);
  };
  gallery.onclose = () => {
    if (!viewing) return;
    const { trigger } = viewing;
    clearPreview();
    viewing = null;
    galleryPhoto.replaceChildren();
    gallerySave.replaceChildren();
    trigger.focus({ preventScroll: true });
  };
  let touchStart, pinch;
  const spread = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  galleryPhoto.addEventListener('touchstart', (event) => {
    touchStart = event.touches.length === 1 ? event.touches[0] : null;
    if (event.touches.length === 2 && viewing) pinch = { distance: spread(event.touches), zoom: viewing.zoom };
  }, { passive: true });
  galleryPhoto.addEventListener('touchmove', (event) => {
    if (!pinch || !pinch.distance || event.touches.length !== 2) return;
    if (event.cancelable) event.preventDefault();
    setZoom(pinch.zoom * spread(event.touches) / pinch.distance);
  }, { passive: false });
  galleryPhoto.addEventListener('touchend', (event) => {
    pinch = null;
    if (!touchStart || viewing?.zoom !== 1) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - touchStart.clientX;
    const dy = touch.clientY - touchStart.clientY;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) movePhoto(dx < 0 ? 1 : -1);
    touchStart = null;
  });
  const shareClose = document.getElementById('share-close');
  shareClose.textContent = copy.close;
  shareClose.onclick = () => shareSheet.close();
  shareSheet.onclose = () => { shareText.value = ''; };
  shareCopy.textContent = copy.copy;
  shareCopy.onclick = async () => {
    shareText.focus();
    shareText.select();
    try {
      await navigator.clipboard.writeText(shareText.value);
      shareNote.textContent = copy.copied;
    } catch {
      shareNote.textContent = copy.selectToCopy;
      try {
        if (document.execCommand?.('copy')) shareNote.textContent = copy.copied;
      } catch {
        // The text stays selected for the client's Copy command.
      }
    }
  };

  async function copyMessage(value, button, caption) {
    try {
      await navigator.clipboard.writeText(value);
      const label = button.getAttribute('aria-label');
      button.dataset.copied = '';
      button.setAttribute('aria-label', button.title = copy.copied);
      if (caption) button.textContent = copy.copied;
      window.setTimeout(() => {
        delete button.dataset.copied;
        button.setAttribute('aria-label', button.title = label);
        if (caption) button.textContent = caption;
      }, 1600);
    } catch {
      if (!button.isConnected || shareSheet.open) return;
      shareText.value = value;
      shareNote.textContent = copy.selectToCopy;
      shareSheet.showModal();
      shareText.focus();
      shareText.select();
    }
  }

  function closeConversation() {
    if (topicHistory) {
      app.close();
      return;
    }
    if (!reading) return;
    const { focus, scroll, abort } = reading;
    reading = null;
    abort.abort();
    if (fileCatalog.open) fileCatalog.close();
    messages.replaceChildren();
    conversation.hidden = true;
    workspace.removeAttribute('data-split');
    pickerView.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
    pickerView.hidden = false;
    app.BackButton?.hide?.();
    if (focus.isConnected) focus.focus({ preventScroll: true });
    else pickerView.querySelector('.session:not(:disabled)')?.focus({ preventScroll: true });
    window.scrollTo(0, scroll);
  }

  function openConversation(session, focus, submit) {
    if (reading?.session === session) {
      conversationTitle.focus({ preventScroll: true });
      return;
    }
    const scroll = reading?.scroll ?? window.scrollY;
    reading?.abort.abort();
    if (fileCatalog.open) fileCatalog.close();
    const view = { focus, submit, session, grant, photos: [], scroll, abort: new AbortController() };
    reading = view;
    const split = !topicHistory;
    workspace.toggleAttribute('data-split', split);
    pickerView.hidden = !split;
    pickerView.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
    if (split) focus.setAttribute('aria-current', 'true');
    conversation.hidden = false;
    app.BackButton?.show?.();
    back.hidden = topicHistory;
    back.textContent = copy.back;
    const historyOnly = readOnly;
    select.hidden = historyOnly;
    conversationFooter.hidden = historyOnly;
    conversation.toggleAttribute('data-read-only', historyOnly);
    historyMode.hidden = !historyOnly;
    historyMode.textContent = copy.historyOnly;
    conversationTitle.textContent = session.title;
    conversationTitle.title = session.title;
    const badge = document.getElementById('conversation-badge');
    showState(session, badge, document.getElementById('conversation-detail'));
    conversationTitle.focus({ preventScroll: true });
    messages.replaceChildren();
    historyScroll.scrollTop = 0;
    select.onclick = submit ? () => submit() : null;
    input.value = drafts.get(session) || '';
    updateComposer();
    composeStatus.textContent = '';
    window.scrollTo(0, 0);

    let loading = false;
    refreshHistory.title = copy.latest;
    refreshHistory.setAttribute('aria-label', copy.latest);
    refreshHistory.onclick = () => read(0, true);

    async function read(before, replace = false) {
      if (loading) return;
      loading = true;
      refreshHistory.disabled = true;
      const hadOlder = !older.hidden;
      older.hidden = true;
      conversationStatus.textContent = copy.historyLoading;
      try {
        const response = await request({ grant: view.grant, history: session.history, before }, view.abort.signal);
        if (reading !== view) return;
        if (response.status === 401) {
          conversationStatus.textContent = copy.unauthorized;
          return;
        }
        if (!response.ok) throw new Error(copy.historyFailure);
        const page = await response.json();
        if (reading !== view) return;
        if (!Array.isArray(page.messages)) throw new Error(copy.historyFailure);
        if (replace) {
          messages.replaceChildren();
          view.photos.length = 0;
        }
        const anchor = messages.firstElementChild;
        const top = anchor?.getBoundingClientRect().top;
        view.photos.unshift(...page.messages.flatMap(message => (message.media || []).filter(media => media.mime.startsWith('image/'))));
        messages.prepend(...page.messages.map((message) => bubble(message, view)));
        conversationStatus.textContent = messages.children.length || page.before ? '' : copy.historyEmpty;
        older.hidden = !page.before;
        older.textContent = copy.earlier;
        older.onclick = () => read(page.before);
        if (anchor) historyScroll.scrollBy(0, anchor.getBoundingClientRect().top - top);
        else if (!before) historyScroll.scrollTo(0, historyScroll.scrollHeight);
      } catch {
        if (reading !== view) return;
        conversationStatus.textContent = copy.historyFailure;
        if (replace && messages.children.length) {
          older.hidden = !hadOlder;
        } else {
          older.hidden = false;
          older.textContent = copy.retry;
          older.onclick = () => read(before, replace);
        }
      } finally {
        loading = false;
        if (reading === view) refreshHistory.disabled = false;
      }
    }
    read(0);
  }

  // Match inline code first so examples in prose stay literal. Fences are
  // tracked separately to keep their contents out of the reference list.
  const messageTokens = /(\x60+)(.*?)\1|:codex-file-citation\{((?:\s*[a-z][\w-]*="(?:\\.|[^"\\\r\n])*")+)\s*\}|\[([^\]\r\n]+)\]\((<[^>\r\n]+>|(?:[^\s()]|\([^\s()]*\))+)\)|(https?:\/\/(?:[^\s<>"\x60()]|\([^\s<>"\x60()]*\))+)/gi;
  const citationAttribute = /([a-z][\w-]*)="((?:\\.|[^"\\\r\n])*)"/gi;

  function localAddress(url) {
    const host = url.hostname.replace(/\.$/, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]') return 'loopback';
    const ipv4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    const mapped = host.match(/^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/);
    if (ipv4 || mapped) {
      const high = mapped ? Number.parseInt(mapped[1], 16) : 0;
      const a = ipv4 ? Number(ipv4[1]) : high >> 8;
      const b = ipv4 ? Number(ipv4[2]) : high & 255;
      if (a === 127 || a === 0) return 'loopback';
      if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return 'private';
      return '';
    }
    if (host === '[::]' || /^\[(?:f[cd]|fe[89ab])/i.test(host) || host.endsWith('.local') ||
        (!host.includes('.') && !host.startsWith('['))) return 'private';
    return '';
  }

  function webAddress(value) {
    try {
      const url = new URL(value);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
    } catch { /* Leave unrecognised addresses as text. */ }
    return null;
  }

  function messagePresentation(body) {
    const lines = [];
    const plain = [];
    const references = new Map();
    let fence;
    for (const line of (body || '').split('\n')) {
      const marker = line.match(/^[ \t]{0,3}(\x60{3,}|~{3,})(.*)$/);
      if (fence || marker) {
        if (!fence) fence = marker[1];
        else if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
        lines.push([line]);
        plain.push(line);
        continue;
      }

      const parts = [];
      let clean = '';
      let offset = 0;
      for (const match of line.matchAll(messageTokens)) {
        const [raw, inlineCode, , attributes, label, href, bare] = match;
        const before = line.slice(offset, match.index);
        parts.push(before);
        clean += before;
        offset = match.index + raw.length;
        if (inlineCode) {
          parts.push(raw);
          clean += raw;
          continue;
        }

        if (attributes) {
          const props = new Map([...attributes.matchAll(citationAttribute)].map(([, key, value]) =>
            [key.toLowerCase(), value.replace(/\\(["\\])/g, '$1')]));
          const path = props.get('path');
          const name = path?.split(/[\\/]/).at(-1);
          if (path && name && !path.includes('://')) {
            if (!references.has(path)) references.set(path, {
              title: name, value: path, caption: props.get('purpose') === 'output' ? copy.outputFile : copy.fileReference,
              button: copy.copyPath,
            });
            if (line.trim() !== raw) parts.push(name);
            clean += name;
            continue;
          }
        } else {
          const address = href ? href.replace(/^<|>$/g, '') : bare.replace(/[.,;!?]+$/, '');
          const url = webAddress(address);
          if (url) {
            const kind = localAddress(url);
            const trailing = bare ? bare.slice(address.length) : '';
            if (kind) {
              const title = label || url.host;
              if (!references.has(url.href)) references.set(url.href, {
                title, value: url.href, address: url.host,
                caption: kind === 'loopback' ? copy.localSite : copy.privateSite, button: copy.copyAddress,
              });
              if (line.trim() !== raw) parts.push(title);
              clean += title;
            } else {
              parts.push({ url, label: label || address });
              clean += label ? raw : address;
            }
            parts.push(trailing);
            clean += trailing;
            continue;
          }
        }
        parts.push(raw);
        clean += raw;
      }
      const rest = line.slice(offset);
      parts.push(rest);
      clean += rest;
      if (!line.trim() || parts.some(part => typeof part !== 'string' || part.trim())) lines.push(parts);
      plain.push(clean);
    }
    while (lines.length && lines[0].every(part => typeof part === 'string' && !part.trim())) lines.shift();
    while (lines.length && lines.at(-1).every(part => typeof part === 'string' && !part.trim())) lines.pop();
    return { lines, plain: plain.join('\n').trim(), references };
  }

  function messageLink({ url, label }) {
    const link = document.createElement('a');
    link.href = url.href;
    link.append(label, fileGlyph('open'));
    link.title = url.host;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.onclick = (event) => {
      const open = url.protocol === 'https:' && url.hostname === 't.me' ? app.openTelegramLink : app.openLink;
      if (!open) return;
      try {
        open.call(app, url.href);
        event.preventDefault();
      } catch { /* Older clients can follow the link normally. */ }
    };
    return link;
  }

  function referenceCard(reference) {
    const card = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = reference.title;
    const caption = document.createElement('small');
    caption.textContent = [reference.caption, reference.address].filter(Boolean).join(' · ');
    card.append(title, caption, referenceCopyButton(reference.value, reference.button, reference.title));
    return card;
  }

  function referenceCopyButton(value, caption, title) {
    const button = action(caption, () => copyMessage(value, button, caption));
    button.className = 'reference-copy';
    button.setAttribute('aria-label', caption + ' · ' + title);
    return button;
  }

  function bubble(message, view) {
    const item = document.createElement('li');
    item.className = message.role === 'user' ? 'bubble user' : 'bubble';
    const label = document.createElement('div');
    label.className = 'message-label';
    label.textContent = message.role === 'user' ? copy.user : copy.assistant;
    const time = document.createElement('time');
    time.dateTime = new Date(message.at).toISOString();
    time.textContent = date.format(message.at);
    label.append(time);
    const presentation = messagePresentation(message.text);
    const copyText = presentation.plain;
    const copyIcon = document.getElementById('copy-icon');
    if (copyText && copyIcon) {
      const copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'icon-button copy-message';
      copyButton.setAttribute('aria-label', copyButton.title = copy.copyMessage);
      copyButton.append(copyIcon.content.cloneNode(true));
      copyButton.onclick = () => copyMessage(copyText, copyButton);
      label.append(copyButton);
    }
    if (message.share) {
      const share = document.createElement('button');
      share.type = 'button';
      share.className = 'icon-button forward';
      share.setAttribute('aria-label', copy.share);
      share.title = copy.share;
      share.append(document.getElementById('forward-icon').content.cloneNode(true));
      share.onclick = () => forwardMessage(message.share, share);
      label.append(share);
    }
    const text = document.createElement('div');
    text.className = 'message-text';
    presentation.lines.forEach((parts, index) => {
      if (index) text.append('\n');
      text.append(...parts.map(part => typeof part === 'string' ? part : messageLink(part)));
    });
    text.hidden = !presentation.lines.length;
    item.append(label, text);
    if (message.media?.length) {
      const attachments = document.createElement('div');
      attachments.className = 'attachments';
      for (const media of message.media) attachments.append(preview(media, view));
      item.append(attachments);
    }
    if (presentation.references.size) {
      const references = document.createElement('ul');
      references.className = 'message-references';
      const values = [...presentation.references.values()];
      // Attachments have their own signed download controls. A citation
      // alone never grants access to the named path.
      references.append(...values.map(referenceCard));
      item.append(references);
    }
    const technical = (message.technical || []).filter(path => !presentation.references.has(path));
    if (technical.length) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = voiceLabel ? voiceLabel + ' · ' + copy.technical : copy.technical;
      details.append(summary);
      for (const path of technical) {
        const line = document.createElement('code');
        line.textContent = path;
        details.append(line, referenceCopyButton(path, copy.copyPath, path.split(/[\\/]/).at(-1)));
      }
      item.append(details);
    }
    return item;
  }

  async function forwardMessage(message, button) {
    const view = reading;
    const presentation = messagePresentation(message.text);
    const hasLocalReferences = presentation.references.size > 0;
    button.disabled = true;
    let note = hasLocalReferences ? copy.shareClean : copy.shareFallback;
    try {
      if (!hasLocalReferences && typeof app.shareMessage === 'function' && (!app.isVersionAtLeast || app.isVersionAtLeast('8.0'))) {
        const response = await request({ grant: view?.grant, share: message.ticket, text: message.text }, view?.abort.signal);
        if (!response.ok) throw new Error(copy.failShare);
        const prepared = await response.json();
        if (reading !== view) return;
        app.shareMessage(prepared.id);
        return;
      }
    } catch { note = copy.failShare + ' ' + copy.shareFallback; }
    finally { button.disabled = false; }
    if (!view || reading !== view) return;
    shareText.value = hasLocalReferences ? presentation.plain : message.text;
    shareNote.textContent = note;
    shareSheet.showModal();
  }

  function mediaURL(media) {
    const source = new URL(media.url, location.href);
    if (source.origin !== location.origin) throw new Error(copy.mediaFailure);
    return source.href;
  }

  function beacon(text) {
    const loading = document.createElement('span');
    loading.className = 'loading-beacon';
    loading.setAttribute('role', 'status');
    const mark = document.createElement('span');
    mark.className = 'beacon-mark';
    mark.setAttribute('aria-hidden', 'true');
    loading.append(mark, text);
    return loading;
  }

  const isImage = (file) => file.mime.startsWith('image/');
  const playable = (file) => isImage(file) || /^(audio|video)\//.test(file.mime);
  const isWord = (file) => file.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const maxDocumentPreview = 12 * 1024 * 1024;
  const previewable = (file) => playable(file) || (file.size <= maxDocumentPreview &&
    (file.mime === 'application/pdf' || file.mime.startsWith('text/') ||
      (isWord(file) && typeof DecompressionStream === 'function')));

  function action(label, click) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = click;
    return button;
  }

  function fileGlyph(glyph) {
    const icon = document.getElementById('file-glyphs').content.querySelector('[data-glyph="' + glyph + '"]').cloneNode(true);
    icon.classList.add('file-glyph');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    return icon;
  }

  function labelFileAction(element, glyph, label) {
    element.classList.add('file-action');
    element.replaceChildren(fileGlyph(glyph), label);
  }

  function downloadButton(media, view) {
    const control = document.createElement('div');
    control.className = 'file-save';
    const note = document.createElement('small');
    note.className = 'file-save-note';
    note.setAttribute('role', 'status');
    let source;
    try {
      source = new URL(mediaURL(media));
      source.searchParams.set('download', '1');
    } catch {
      note.textContent = copy.mediaFailure;
      control.append(note);
      return control;
    }

    if (source.protocol !== 'https:' || !app.downloadFile || (app.isVersionAtLeast && !app.isVersionAtLeast('8.0'))) {
      const link = document.createElement('a');
      link.className = 'file-save-link';
      link.href = source.href;
      link.download = media.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      labelFileAction(link, 'download', copy.browserSave);
      link.onclick = () => { note.textContent = copy.browserDownloads; };
      control.append(link, note);
      return control;
    }

    const button = action(copy.download);
    labelFileAction(button, 'download', copy.download);
    button.dataset.download = '';
    button.setAttribute('aria-label', copy.download + ' · ' + media.name);
    button.onclick = async () => {
      button.disabled = true;
      note.textContent = copy.downloading;
      try {
        const response = await fetch(source, { method: 'HEAD', credentials: 'omit', signal: view.abort.signal });
        if (!response.ok) throw new Error(copy.mediaFailure);
        if (reading !== view || !button.isConnected) return;
        note.textContent = copy.telegramSave;
        app.downloadFile({ url: source.href, file_name: media.name }, accepted => {
          note.textContent = accepted ? copy.telegramDownloads : copy.cancelledDownload;
        });
      } catch {
        note.textContent = copy.mediaFailure + ' · ' + copy.retry;
      } finally {
        button.disabled = false;
      }
    };
    control.append(button, note);
    return control;
  }

  function nativeFileActions(media, view, control) {
    const note = document.createElement('small');
    note.className = 'file-save-note';
    note.setAttribute('role', 'status');
    const toolbar = document.createElement('div');
    toolbar.className = 'native-file-buttons';
    let preparedFile;
    const canShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function' &&
      media.size <= maxDocumentPreview && navigator.canShare({ files: [new File([], media.name, { type: media.mime })] });
    if (canShare) {
      const open = action(copy.openWith, async () => {
        open.disabled = true;
        try {
          if (!preparedFile) {
            note.textContent = copy.downloading;
            const response = await fetch(mediaURL(media), { credentials: 'omit', signal: view.abort.signal });
            if (!response.ok || !response.body) throw new Error();
            preparedFile = new File([await boundedBytes(response.body, maxDocumentPreview)], media.name, { type: media.mime });
            if (!navigator.canShare({ files: [preparedFile] })) throw new Error();
            if (!open.isConnected || reading !== view) return;
            labelFileAction(open, 'open', copy.chooseApp);
            if (navigator.userActivation && !navigator.userActivation.isActive) {
              note.textContent = copy.chooseAppNote;
              return;
            }
          }
          await navigator.share({ files: [preparedFile] });
          note.textContent = '';
        } catch (error) {
          note.textContent = error.name === 'AbortError' ? '' : copy.openFailed;
        } finally {
          open.disabled = false;
        }
      });
      labelFileAction(open, 'open', copy.openWith);
      toolbar.append(open);
    }

    if (typeof window.showSaveFilePicker === 'function') {
      const chooseFolder = action(copy.saveInFolder, async () => {
        chooseFolder.disabled = true;
        try {
          const handle = await window.showSaveFilePicker({ suggestedName: media.name });
          if (!chooseFolder.isConnected || reading !== view) return;
          note.textContent = copy.downloading;
          const response = await fetch(mediaURL(media), { credentials: 'omit', signal: view.abort.signal });
          if (!response.ok || !response.body) throw new Error();
          await response.body.pipeTo(await handle.createWritable(), { signal: view.abort.signal });
          note.textContent = copy.savedInFolder;
        } catch (error) {
          note.textContent = error.name === 'AbortError' ? '' : copy.saveFailed;
        } finally {
          chooseFolder.disabled = false;
        }
      });
      labelFileAction(chooseFolder, 'folder', copy.saveInFolder);
      toolbar.append(chooseFolder);
    }
    if (toolbar.childElementCount) control.append(toolbar, note);
  }

  function fileActions(media, view) {
    const control = document.createElement('div');
    control.className = 'file-actions';
    control.append(downloadButton(media, view));
    nativeFileActions(media, view, control);
    return control;
  }

  function fileFormat(file) {
    return file.name.includes('.') ? file.name.split('.').at(-1).toUpperCase() : file.mime.split('/').at(-1).toUpperCase();
  }

  const fileSize = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 });
  function fileInfo(file, legacy) {
    if (legacy || !Number.isFinite(file.size)) return fileFormat(file);
    const [scale, unit] = file.size >= 1048576 ? [1048576, 'MiB'] : file.size >= 1024 ? [1024, 'KiB'] : [1, 'B'];
    return fileFormat(file) + ' · ' + fileSize.format(file.size / scale) + ' ' + unit;
  }

  function renderFileGroup(files, view, mediaGrid, legacy) {
    const rows = document.createElement('ul');
    rows.className = mediaGrid ? 'media-grid' : 'document-list';
    const entries = files.filter(previewable);
    for (const file of files) {
      const row = document.createElement('li');
      const identity = document.createElement(previewable(file) ? 'button' : 'div');
      identity.className = 'file-identity';
      if (identity.tagName === 'BUTTON') {
        identity.type = 'button';
        identity.setAttribute('aria-label', copy.preview + ' · ' + file.name);
        identity.onclick = () => openGallery(file, view, identity, entries);
      }
      const format = document.createElement('span');
      format.className = 'file-format';
      const kind = isImage(file) ? 'image' : file.mime.startsWith('video/') ? 'video' :
        file.mime.startsWith('audio/') ? 'audio' : /(?:zip|rar|7z)$/i.test(file.name) ? 'archive' : 'file';
      format.append(fileGlyph(kind), fileFormat(file));
      if (mediaGrid && isImage(file) && file.size <= 1024 * 1024) {
        try {
          const thumbnail = document.createElement('img');
          thumbnail.alt = '';
          thumbnail.loading = 'lazy';
          thumbnail.decoding = 'async';
          thumbnail.addEventListener('error', () => thumbnail.remove(), { once: true });
          thumbnail.src = mediaURL(file);
          identity.append(thumbnail);
        } catch { /* The format badge remains when the preview is unavailable. */ }
      }
      const name = document.createElement('strong');
      name.textContent = file.name;
      const meta = document.createElement('small');
      meta.textContent = fileInfo(file, legacy);
      identity.append(format, name, meta);
      row.append(identity, previewable(file) ? downloadButton(file, view) : fileActions(file, view));
      rows.append(row);
    }
    return rows;
  }

  async function openFiles(view) {
    if (!view || fileCatalog.open) return;
    fileCatalog.showModal();
    filesContent.replaceChildren(beacon(copy.filesLoading));
    try {
      const response = await request({ grant: view.grant, history: view.session.history, files: true }, view.abort.signal);
      if (!response.ok) throw new Error(response.status === 401 ? copy.unauthorized : copy.mediaFailure);
      const { files = [], legacy_files: legacy = false } = await response.json();
      if (reading !== view || !fileCatalog.open) return;
      const notice = document.createElement('p');
      notice.hidden = !legacy;
      notice.textContent = copy.legacyFiles;
      if (!files.length) {
        filesContent.textContent = legacy ? copy.legacyFiles : copy.filesEmpty;
        return;
      }
      const media = files.filter(playable);
      const documents = files.filter(file => !playable(file));
      const navigation = document.createElement('nav');
      navigation.className = 'file-filters';
      navigation.setAttribute('aria-label', copy.files);
      const list = document.createElement('div');
      const filter = document.createElement('input');
      filter.type = 'search';
      filter.className = 'file-search';
      filter.placeholder = useRussian ? 'Поиск по имени файла' : 'Find a file by name';
      filter.setAttribute('aria-label', filter.placeholder);
      const groups = [[copy.mediaTab, media, true], [copy.filesTab, documents, false]].filter(([, group]) => group.length);
      let selected = 0;
      const renderFiles = () => {
        const [, group, grid] = groups[selected];
        const needle = filter.value.trim().toLocaleLowerCase();
        const matches = needle ? files.filter(file => file.name.toLocaleLowerCase().includes(needle)) : group;
        if (matches.length) list.replaceChildren(renderFileGroup(matches, view, grid && !needle, legacy));
        else {
          const note = document.createElement('p');
          note.setAttribute('role', 'status');
          note.textContent = useRussian ? 'Файлы не найдены.' : 'No matching files.';
          list.replaceChildren(note);
        }
      };
      const buttons = groups.map(([label, group], index) => {
        const button = action(label + ' · ' + group.length, () => {
          selected = index;
          buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
          renderFiles();
        });
        navigation.append(button);
        return button;
      });
      filter.addEventListener('input', renderFiles);
      filesContent.replaceChildren(notice, filter, navigation, list);
      buttons[0].click();
    } catch (error) {
      if (reading === view && fileCatalog.open) filesContent.textContent = error.message || copy.mediaFailure;
    }
  }

  function openGallery(media, view, trigger, entries = view.photos) {
    const index = entries.indexOf(media);
    if (index < 0) return;
    viewing = { entries, index, trigger, view, zoom: 1 };
    gallery.showModal();
    showPhoto();
  }

  function movePhoto(step) {
    if (!viewing) return;
    const next = viewing.index + step;
    if (next < 0 || next >= viewing.entries.length) return;
    viewing.index = next;
    showPhoto();
  }

  function setZoom(scale) {
    const image = galleryPhoto.querySelector('img:not([hidden])');
    if (!viewing || !image) return;
    const old = viewing.zoom;
    const next = Math.min(4, Math.max(1, scale));
    const { clientWidth: width, clientHeight: height, scrollLeft: x, scrollTop: y } = galleryPhoto;
    viewing.zoom = next;
    image.style.width = image.style.height = (next * 100) + '%';
    galleryPhoto.scrollTo((x + width / 2) * next / old - width / 2, (y + height / 2) * next / old - height / 2);
    zoomIn.disabled = next === 4;
    zoomOut.disabled = next === 1;
  }

  let previewAbort, previewURL;
  function clearPreview() {
    previewAbort?.abort();
    previewAbort = undefined;
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = undefined;
  }

  async function boundedBytes(stream, limit) {
    const reader = stream.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > limit) throw new Error(copy.previewUnavailable);
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  async function wordText(bytes) {
    const data = new DataView(bytes.buffer);
    const u16 = at => data.getUint16(at, true);
    const u32 = at => data.getUint32(at, true);
    const decoder = new TextDecoder();
    // Locate the central directory, since local ZIP headers can omit sizes
    // when an entry uses a streaming data descriptor.
    let end = bytes.length - 22;
    const first = Math.max(0, end - 65535);
    while (end >= first && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
    if (end < first) throw new Error(copy.previewUnavailable);
    let directory = u32(end + 16);
    const maxXML = 2 * 1024 * 1024;
    for (let n = 0, entries = u16(end + 10); n < entries; n++) {
      if (directory + 46 > end || u32(directory) !== 0x02014b50) break;
      const start = directory + 46;
      const nameLength = u16(directory + 28);
      const next = start + nameLength + u16(directory + 30) + u16(directory + 32);
      if (next > end) break;
      const name = decoder.decode(bytes.subarray(start, start + nameLength));
      if (name !== 'word/document.xml') {
        directory = next;
        continue;
      }
      const method = u16(directory + 10);
      const size = u32(directory + 20);
      const local = u32(directory + 42);
      if (local + 30 > end || u32(local) !== 0x04034b50 || size > maxXML ||
          u32(directory + 24) > maxXML || (u16(directory + 8) & 1)) break;
      const payload = local + 30 + u16(local + 26) + u16(local + 28);
      if (payload + size > end || (method !== 0 && method !== 8)) break;
      const content = bytes.subarray(payload, payload + size);
      const xml = decoder.decode(method === 0 ? content : await boundedBytes(
        new Blob([content]).stream().pipeThrough(new DecompressionStream('deflate-raw')), maxXML));
      if (/<!DOCTYPE/i.test(xml)) break;
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const paragraphs = [...doc.getElementsByTagNameNS('*', 'p')].map(paragraph =>
        [...paragraph.getElementsByTagNameNS(paragraph.namespaceURI, 't')].map(run => run.textContent).join(''));
      if (paragraphs.some(Boolean)) return paragraphs.join('\n\n');
      break;
    }
    throw new Error(copy.previewUnavailable);
  }

  async function showDocument(file, placeholder) {
    const load = new AbortController();
    previewAbort = load;
    try {
      const response = await fetch(mediaURL(file), { credentials: 'omit', signal: load.signal });
      if (!response.ok || !response.body) throw new Error(copy.previewUnavailable);
      const bytes = await boundedBytes(response.body, maxDocumentPreview);
      if (previewAbort !== load || load.signal.aborted) return;
      if (file.mime === 'application/pdf') {
        if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error(copy.previewUnavailable);
        previewURL = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const frame = document.createElement('iframe');
        frame.title = file.name;
        frame.src = previewURL;
        const preview = document.createElement('div');
        preview.className = 'pdf-preview';
        const note = document.createElement('p');
        note.textContent = copy.pdfPreviewNote;
        preview.append(frame, note);
        placeholder.replaceWith(preview);
        return;
      }
      const text = isWord(file) ? await wordText(bytes) : new TextDecoder().decode(bytes);
      if (previewAbort !== load || load.signal.aborted) return;
      const content = document.createElement('div');
      content.className = 'file-text-preview';
      if (isWord(file)) {
        const note = document.createElement('p');
        note.textContent = copy.documentText;
        content.append(note);
      }
      const body = document.createElement('pre');
      body.textContent = text;
      content.append(body);
      placeholder.replaceWith(content);
    } catch {
      if (previewAbort !== load || load.signal.aborted) return;
      const note = document.createElement('p');
      note.className = 'preview-notice';
      note.textContent = copy.previewUnavailable;
      placeholder.replaceWith(note);
    }
  }

  function showPhoto() {
    clearPreview();
    const { entries, index, view } = viewing;
    const media = entries[index];
    const image = isImage(media);
    const video = media.mime.startsWith('video/');
    galleryCount.textContent = (index + 1) + ' / ' + entries.length;
    galleryName.textContent = media.name;
    gallerySave.replaceChildren(fileActions(media, view));
    galleryPrev.disabled = index === 0;
    galleryNext.disabled = index + 1 === entries.length;
    galleryPrev.hidden = galleryNext.hidden = entries.length === 1;
    galleryZoom.hidden = true;
    viewing.zoom = 1;
    const placeholder = beacon(image ? copy.image : video ? copy.video : copy.previewLoading);
    galleryPhoto.replaceChildren(placeholder);
    galleryPhoto.scrollTo(0, 0);
    if (!playable(media)) {
      showDocument(media, placeholder);
      return;
    }
    const player = document.createElement(image ? 'img' : video ? 'video' : 'audio');
    player.hidden = true;
    if (image) {
      player.alt = media.name;
      player.draggable = false;
      player.ondblclick = () => setZoom(viewing.zoom === 1 ? 2 : 1);
    } else {
      player.controls = true;
      player.playsInline = true;
      player.preload = 'metadata';
    }
    player.addEventListener(image ? 'load' : 'loadedmetadata', () => {
      if (player.parentNode !== galleryPhoto) return;
      placeholder.remove();
      player.hidden = false;
      galleryZoom.hidden = !image;
      if (image) setZoom(1);
    }, { once: true });
    player.onerror = () => { placeholder.replaceWith(action(copy.mediaFailure + ' · ' + copy.retry, showPhoto)); };
    galleryPhoto.append(player);
    try { player.src = mediaURL(media); }
    catch { placeholder.textContent = copy.previewUnavailable; }
  }

  function preview(media, view) {
    const tile = document.createElement('figure');
    const area = document.createElement('div');
    area.className = 'media-area';
    tile.className = 'file-attachment';
    const name = document.createElement('figcaption');
    name.textContent = media.name;
    if (previewable(media)) {
      const button = action(copy.preview, () => openGallery(media, view, button, isImage(media) ? view.photos : [media]));
      button.setAttribute('aria-label', copy.preview + ' · ' + media.name);
      area.append(button);
    }
    area.append(downloadButton(media, view));
    tile.append(name, area);
    return tile;
  }

  function terminalDialog(output) {
    const lines = output.split('\n').map(line => line.trim());
    const visible = lines.filter(line => line && !/^[─━╭╮╰╯│╔╗╚╝═]+$/.test(line)).slice(-22);
    let heading = visible.length - 1;
    while (heading >= 0 && !/^(?:allow codex to use\b|adding a new directory:|accessing workspace:|do you want to proceed\?|questions? \d+\/\d+)/i.test(visible[heading])) heading--;
    if (heading >= 0) {
      const body = visible.slice(heading + 1);
      const options = [];
      const context = [];
      for (const line of body) {
        if (options.length && /(?:enter to submit|press [↓↑]|esc to (?:cancel|exit)|tab to add notes)/i.test(line)) break;
        const choice = /^(?:([›❯➤])\s*)?(\d+\.\s+.+|(?:yes|no),?\s+.+)$/i.exec(line);
        if (choice) options.push({ label: choice[2], selected: Boolean(choice[1]) });
        else if (!options.length && !/^(?:security guide|press [↓↑])/i.test(line)) context.push(line);
      }
      const hasFooter = body.slice(-4).some(line => /(?:enter to submit|esc to (?:cancel|exit)|tab to add notes|press\s*[↓↑])/i.test(line));
      if (hasFooter && options.length >= 2 && options.filter(option => option.selected).length === 1) {
        return { title: visible[heading], context: context.join('\n'), options };
      }
    }
    const recent = output.split('\n').map(line => line.trimEnd());
    while (recent.length && recent.at(-1) === '') recent.pop();
    return { preview: recent.filter(line => !/^\s*[─━╭╮╰╯│╔╗╚╝═]+\s*$/.test(line)).slice(-10).map(line => line.trimStart()).join('\n').trim() };
  }

  function paintTerminal(target, output) {
    const fragment = document.createDocumentFragment();
    const rules = [
      ['error', /^(?:[✖✗⨯]|(?:error|fatal|ошибка|сбой)(?=[:\s]|$)|.*\b(?:permission denied|access denied|traceback)\b)/i],
      ['warning', /^(?:[⚠!]|(?:warn(?:ing)?|предупреждение)(?=[:\s]|$))/i],
      ['success', /^(?:[✓✔✅]|(?:pass(?:ed)?|success|готово)(?=[:\s]|$))/i],
      ['command', /^(?:[›❯➜$]|(?:allow codex to use|adding a new directory|question\s+\d+\/\d+)\b)/i],
      ['activity', /^(?:[•▸⏺]|(?:running|thinking|checking|выполняю|проверяю)(?=[:\s]|$))/i],
      ['meta', /^(?:[─━╭╮╰╯│]+$|enter to |tab to |esc to |ctrl\+|shift\+tab)/i],
    ];
    output.split('\n').forEach((line, index) => {
      if (index) fragment.append('\n');
      const tone = rules.find(([, pattern]) => pattern.test(line.trim()))?.[0];
      if (!tone) fragment.append(line);
      else {
        const styled = document.createElement('span');
        styled.className = `terminal-line-${tone}`;
        styled.textContent = line;
        fragment.append(styled);
      }
    });
    target.replaceChildren(fragment);
  }

  function openTerminal(id) {
    const element = name => document.getElementById(`terminal-${name}`);
    const pane = element('interaction');
    const screen = element('screen');
    const state = element('status');
    const keys = element('keys');
    const extraKeys = element('extra-keys');
    const extra = element('extra');
    const field = element('text');
    const paste = element('paste');
    const refresh = element('refresh');
    const details = element('details');
    const labels = element('options');
    const preview = element('preview');
    const question = element('question');
    const context = element('context');
    const prompt = question.closest('article');
    const t = (ru, en) => useRussian ? ru : en;
    document.getElementById('picker').hidden = true;
    document.body.classList.add('terminal-active');
    pane.hidden = false;
    pane.setAttribute('aria-labelledby', 'terminal-title');
    document.title = element('title').textContent = t('Терминал сессии', 'Session terminal');
    element('details-title').textContent = t('Весь вывод терминала', 'Full terminal output');
    element('wrap-label').textContent = t('Переносить длинные строки', 'Wrap long lines');
    screen.setAttribute('aria-label', element('details-title').textContent);
    keys.setAttribute('aria-label', t('Основные клавиши', 'Main keys'));
    extraKeys.setAttribute('aria-label', t('Дополнительные клавиши', 'More keys'));
    refresh.title = t('Обновить экран', 'Refresh screen');
    refresh.setAttribute('aria-label', refresh.title);
    extra.setAttribute('aria-label', t('Дополнительные клавиши', 'More keys'));
    paste.textContent = t('Ввести текст', 'Type text');
    field.placeholder = t('Текст для терминала', 'Text for the terminal');
    field.setAttribute('aria-label', field.placeholder);
    preview.setAttribute('aria-label', t('Текущий экран', 'Current screen'));
    labels.setAttribute('role', 'list');
    prompt.hidden = true;
    const syncViewport = () => {
      const visualViewport = window.visualViewport;
      const availableHeight = visualViewport?.scale === 1 ? visualViewport.height : window.innerHeight;
      const height = Math.min(availableHeight, app.viewportHeight || Infinity);
      pane.style.setProperty('--terminal-height', `${Math.floor(height)}px`);
      pane.dataset.compact = String(height < 360);
    };
    // Fit the compact sheet and the on-screen keyboard without forcing fullscreen.
    syncViewport();
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.addEventListener('resize', syncViewport);
    app.onEvent?.('viewportChanged', syncViewport);

    let frame = '';
    let active;
    let closed = false;
    let timer;
    let lastScreen;
    let visibleMenu;
    let moving = false;
    let pinnedStatus = false;
    const buttons = [paste];
    const keyLabels = [
      [keys, 'up', '↑', 'Вверх', 'Up'], [keys, 'down', '↓', 'Вниз', 'Down'], [keys, 'enter', 'Enter ↵', 'Передать Enter', 'Send Enter key'],
      [extraKeys, 'left', '←', 'Влево', 'Left'], [extraKeys, 'right', '→', 'Вправо', 'Right'],
      [extraKeys, 'space', '␣', 'Пробел', 'Space'], [extraKeys, 'tab', 'Tab', 'Tab', 'Tab'],
      [extraKeys, 'backtab', '⇧ Tab', 'Shift+Tab', 'Shift+Tab'],
      [extraKeys, 'backspace', '⌫', 'Удалить символ', 'Backspace'], [extraKeys, 'escape', 'Esc', 'Escape', 'Escape'],
    ];
    for (const [parent, key, caption, ru, en] of keyLabels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = caption;
      button.setAttribute('aria-label', t(ru, en));
      if (key === 'enter') button.dataset.primary = 'true';
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') !== 'true') update({ key });
      });
      buttons.push(button);
      parent.append(button);
    }
    const tell = (message, tone = '') => {
      if (state.textContent !== message) state.textContent = message;
      state.dataset.tone = tone;
    };
    const updateControls = () => {
      // Keep focus on the same button while the terminal round trip is pending.
      const unavailable = !frame || active?.mutating === true || moving || closed;
      for (const button of buttons) {
        const emptyText = button === paste && field.value.length === 0;
        button.setAttribute('aria-disabled', String(unavailable || emptyText));
      }
      labels.querySelectorAll('button').forEach(button => button.setAttribute('aria-disabled', String(unavailable)));
      refresh.setAttribute('aria-disabled', String(closed || moving || Boolean(active)));
    };
    const drawScreen = output => {
      if (lastScreen === output) return;
      const oldBottom = screen.scrollHeight - screen.scrollTop - screen.clientHeight < 48;
      const first = lastScreen === undefined;
      lastScreen = output;
      paintTerminal(screen, output);
      if (details.open && (first || oldBottom)) screen.scrollTop = screen.scrollHeight;
      const view = terminalDialog(output);
      visibleMenu = view;
      question.textContent = view.title || '';
      context.textContent = view.context || '';
      question.hidden = !view.title;
      context.hidden = !view.context;
      if (view.title) prompt.setAttribute('aria-labelledby', question.id);
      else prompt.removeAttribute('aria-labelledby');
      const options = view.options || [];
      const previousOption = document.activeElement?.closest('[data-option]');
      if (labels.children.length !== options.length || options.some((option, index) =>
        labels.children[index].textContent !== option.label)) {
        labels.replaceChildren(...options.map((option, index) => {
          const li = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.option = String(index);
          button.textContent = option.label;
          button.addEventListener('click', () => {
            if (button.getAttribute('aria-disabled') !== 'true') selectOption(index);
          });
          li.append(button);
          return li;
        }));
        if (previousOption) labels.querySelectorAll('button')[Number(previousOption.dataset.option)]?.focus({ preventScroll: true });
      }
      options.forEach((option, index) => {
        const li = labels.children[index];
        if (option.selected) li.setAttribute('aria-current', 'true');
        else li.removeAttribute('aria-current');
        li.firstElementChild.setAttribute('aria-pressed', String(option.selected));
      });
      labels.hidden = !view.options;
      paintTerminal(preview, view.preview || '');
      preview.hidden = Boolean(view.options);
      prompt.hidden = !view.title && !view.preview;
    };
    tell(t('Подключаюсь…', 'Connecting…'));
    updateControls();

    function schedule() {
      clearTimeout(timer);
      if (!closed && !moving && !document.hidden) timer = setTimeout(update, 1400);
    }
    async function selectOption(destination) {
      const options = visibleMenu?.options;
      let selected = options?.findIndex(option => option.selected) ?? -1;
      if (moving || active?.mutating || !frame || !options?.[destination] || selected < 0 ||
        options.filter(option => option.selected).length !== 1 || options.length > 9) return;
      const signature = menuIdentity(visibleMenu);
      moving = true;
      updateControls();
      try {
        while (selected !== destination) {
          const direction = selected < destination ? 1 : -1;
          if (!await update({key: direction > 0 ? 'down' : 'up'})) throw new Error('navigation failed');
          const expected = selected + direction;
          // A PTY write can be acknowledged before Codex paints its new focus.
          for (let attempt = 0; attempt < 4; attempt++) {
            if (closed || document.hidden || menuIdentity(visibleMenu) !== signature) throw new Error('menu changed');
            const current = visibleMenu.options.findIndex(option => option.selected);
            if (current === expected) break;
            if (current !== selected) throw new Error('selection moved unexpectedly');
            await new Promise(resolve => setTimeout(resolve, 120));
            if (!await update()) throw new Error('navigation refresh failed');
          }
          if (menuIdentity(visibleMenu) !== signature || !visibleMenu.options[expected]?.selected) throw new Error('option did not move');
          selected = expected;
        }
        pinnedStatus = true;
        tell(t('Вариант выделен. Нажмите Enter для подтверждения.', 'Option selected. Press Enter to confirm.'));
      } catch {
        pinnedStatus = true;
        tell(t('Меню изменилось или ещё обновляется. Проверьте выделенный вариант.', 'The menu changed or is still updating. Check the selected option.'), 'error');
      } finally {
        moving = false;
        updateControls();
        schedule();
      }
    }

    function menuIdentity(menu) {
      return menu?.options && JSON.stringify([menu.title, menu.context, menu.options.map(option => option.label)]);
    }

    async function update(input) {
      if (closed || active?.mutating || (input && !frame) || (active && !input)) return;
      active?.controller.abort();
      clearTimeout(timer);
      const turn = { controller: new AbortController(), mutating: Boolean(input) };
      active = turn;
      if (input) {
        pinnedStatus = false;
        tell(t('Передаю ввод…', 'Sending input…'));
      }
      updateControls();
      const timeout = setTimeout(() => turn.controller.abort(), 8000);
      try {
        const response = await request({ interaction: id, init_data: app.initData,
          terminal: input ? { ...input, frame } : {} }, turn.controller.signal);
        if (active !== turn) return;
        if (response.status === 403 || response.status === 410) {
          closed = true;
          frame = '';
          drawScreen('');
          tell(response.status === 410
            ? t('Ссылка устарела. Откройте свежую карточку в чате.', 'This link expired. Open a newer card in Telegram.')
            : t('Ответить может владелец, подключивший бота.', 'Only the paired bot owner can respond.'), 'error');
          return;
        }
        if (!response.ok) throw new Error('terminal request failed');
        const view = await response.json();
        if (active !== turn) return;
        frame = view.frame || '';
        drawScreen(view.screen || '');
        if (input?.text && field.value === input.text) field.value = '';
        if (input) {
          pinnedStatus = true;
          tell(input.text ? t('Текст введён в терминал.', 'Text typed in the terminal.')
            : t('Клавиша передана.', 'Key sent.'));
        } else if (!pinnedStatus) {
          tell(t('На связи', 'Connected'));
        }
        return true;
      } catch {
        if (active !== turn) return;
        frame = '';
        pinnedStatus = Boolean(input);
        tell(input
          ? t('Ввод не подтверждён. Сверьте обновлённый экран.', 'Input was not confirmed. Check the refreshed screen.')
          : t('Связь прервалась. Подключаюсь…', 'Connection interrupted. Reconnecting…'), 'error');
      } finally {
        clearTimeout(timeout);
        if (active === turn) {
          active = undefined;
          updateControls();
          schedule();
        }
      }
    }
    pane.addEventListener('keydown', event => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) {
        event.preventDefault();
      }
    });
    extra.addEventListener('click', () => {
      extraKeys.hidden = !extraKeys.hidden;
      extra.setAttribute('aria-expanded', String(!extraKeys.hidden));
    });
    details.addEventListener('toggle', () => {
      if (details.open) screen.scrollTop = screen.scrollHeight;
    });
    element('wrap').addEventListener('change', event => screen.classList.toggle('terminal-screen-wrap', event.target.checked));
    field.addEventListener('input', updateControls);
    element('form').addEventListener('submit', event => {
      event.preventDefault();
      if (paste.getAttribute('aria-disabled') !== 'true') update({ text: field.value });
    });
    refresh.addEventListener('click', () => {
      if (refresh.getAttribute('aria-disabled') !== 'true') update();
    });
    document.addEventListener('visibilitychange', () => {
      clearTimeout(timer);
      if (!document.hidden && !moving) update();
    });
    window.addEventListener('pagehide', () => clearTimeout(timer));
    update();
  }

  function request(data, signal) {
    return fetch(new URL('./launch', location.href), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      signal,
      body: JSON.stringify({ grant, ...data }),
    });
  }

  function setPickerButtons() {
    pickerPages.hidden = [previousPage, more, retryPicker].every((button) => button.hidden);
  }

  function show(page, offset = 0) {
    if (!page || !Array.isArray(page.sessions) || (page.sessions.length && typeof page.nonce !== 'string')) return;
    voiceLabel = page.voice || '';
    list.replaceChildren();
    more.hidden = true;
    retryPicker.hidden = true;
    previousPage.hidden = !grant || !offset;
    previousPage.onclick = () => load(Math.max(0, offset - pageSize), true);
    setPickerButtons();
    if (!page.sessions.length) {
      status.textContent = copy.empty;
      return;
    }
    const expired = () => !Number.isFinite(page.expires) || Date.now() >= page.expires;
    if (expired() && !grant) {
      status.textContent = copy.expired;
      return;
    }
    const choose = async (choice, prompt = '', statusOnly = false) => {
      if (pickerLoading || dispatching) return;
      const feedback = prompt || statusOnly ? composeStatus : reading ? conversationStatus : status;
      dispatching = true;
      const view = reading;
      updateComposer();
      feedback.textContent = copy.sending;
      let sent = false;
      try {
        let selection = { nonce: page.nonce, choice };
        const ticket = page.sessions[choice]?.history;
        if (grant && ticket) {
          const response = await request({ prepare: ticket });
          if (!response.ok) {
            feedback.textContent = response.status === 401 ? copy.unauthorized :
              response.status === 409 ? copy.draft : copy.failed;
            return;
          }
          selection = await response.json();
        } else if (expired()) {
          feedback.textContent = copy.expired;
          return;
        }
        if (prompt) selection.prompt = prompt;
        if (statusOnly) selection.status = true;
        const data = JSON.stringify(selection);
        if (new TextEncoder().encode(data).length > 4096) {
          feedback.textContent = copy.tooLong;
          return;
        }
        if (menuLaunch) {
          const response = await request({ init_data: app.initData, submit: selection });
          if (!response.ok) {
            feedback.textContent = response.status === 401 ? copy.unauthorized :
              response.status === 409 ? copy.draft : copy.failed;
            return;
          }
          sent = true;
          if (prompt && view) drafts.delete(view.session);
          app.close();
        } else {
          app.sendData(data);
        }
        sent = true;
      } catch {
        if (!sent) feedback.textContent = prompt || statusOnly ? copy.sendError : copy.failed;
      } finally {
        dispatching = sent;
        updateComposer();
      }
    };
    const groups = new Map();
    page.sessions.forEach((session, index) => {
      const item = row.content.cloneNode(true);
      const rows = hostRows(session, groups);
      const title = item.querySelector('.title');
      title.textContent = session.title;
      title.title = session.title;
      showState(session, item.querySelector('.state-pill'), item.querySelector('.session-detail'), rows !== list);
      showAgents(session, item);
      const submit = (prompt, statusOnly) => { if (!readOnly) return choose(index, prompt, statusOnly); };
      const sessionButton = item.querySelector('.session');
      const canChat = grant && session.history;
      sessionButton.disabled = readOnly && !canChat;
      if (reading?.session === session) {
        sessionButton.setAttribute('aria-current', 'true');
        reading.focus = sessionButton;
      }
      sessionButton.addEventListener('click', () => {
        if (pickerLoading || dispatching) return;
        if (canChat) openConversation(session, sessionButton, submit);
        else submit();
      });
      if (!readOnly && grant && session.history) {
        const button = item.querySelector('.select-session');
        button.title = copy.select;
        button.setAttribute('aria-label', copy.select + ' · ' + session.title);
        button.hidden = false;
        button.onclick = () => submit();
      }
      rows.append(item);
    });
    more.hidden = !page.more;
    more.onclick = () => grant ? load(page.next, true) : choose(-1);
    setPickerButtons();
    status.textContent = readOnly ? copy.browse : (page.hint || copy.ready);
  }

  let pickerLoading = false;
  let pageSize = 0;
  const pickerPagesByOffset = new Map();
  async function load(offset, focusList = false) {
    if (pickerLoading || dispatching) return;
    const cached = pickerPagesByOffset.get(offset);
    // Keep an exact page identity on backward navigation, including its drafts.
    if (cached?.expires > Date.now()) {
      show(cached, offset);
      if (focusList) list.querySelector('.session:not(:disabled)')?.focus({ preventScroll: true });
      return;
    }
    pickerLoading = true;
    retryPicker.hidden = true;
    [more, previousPage, retryPicker].forEach((button) => { button.disabled = true; });
    list.setAttribute('aria-busy', 'true');
    setPickerButtons();
    status.textContent = copy.loading;
    const retry = () => {
      retryPicker.onclick = () => load(offset, focusList);
      retryPicker.hidden = false;
      setPickerButtons();
    };
    try {
      const response = await request({ offset });
      if (!response.ok) {
        status.textContent = response.status === 401 ? copy.unauthorized :
          response.status === 409 ? copy.draft : copy.unavailable;
        if (response.status !== 401) retry();
        return;
      }
      const page = await response.json();
      if (!Array.isArray(page.sessions)) throw new Error(copy.unavailable);
      if (!offset) pageSize = page.next || page.sessions.length;
      pickerPagesByOffset.set(offset, page);
      readOnly = readOnly || page.read_only === true;
      show(page, offset);
      if (focusList) list.querySelector('.session:not(:disabled)')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } catch {
      status.textContent = copy.unavailable;
      retry();
    } finally {
      pickerLoading = false;
      list.removeAttribute('aria-busy');
      [more, previousPage, retryPicker].forEach((button) => { button.disabled = false; });
    }
  }

  async function connectMenu() {
    retryPicker.hidden = true;
    setPickerButtons();
    status.textContent = copy.loading;
    try {
      const response = await request({ init_data: app.initData, topic: topicLaunch ? topic : '' });
      if (response.ok) {
        const page = await response.json();
        grant = page.grant;
        readOnly = page.read_only === true;
        if (typeof grant === 'string' && grant) {
          if (page.session) {
            topicHistory = true;
            openConversation(page.session, conversationTitle, () => {});
            return;
          }
          await load(0);
          return;
        }
      }
      status.textContent = response.status === 401 ? copy.unauthorized : copy.unavailable;
      if (response.status === 401) return;
    } catch {
      status.textContent = copy.unavailable;
    }
    retryPicker.onclick = connectMenu;
    retryPicker.hidden = false;
    setPickerButtons();
  }

  if (start.startsWith('terminal_') && app.initData) {
    openTerminal(start);
  } else if (menuLaunch && app.initData) {
    connectMenu();
  } else if (grant && !menuLaunch) {
    load(0);
  } else if (!menuLaunch) {
    show(picker);
  }
})();
