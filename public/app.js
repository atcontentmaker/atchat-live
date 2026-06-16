const nameInput = document.querySelector('#nameInput');
const refreshNameButton = document.querySelector('#refreshNameButton');
const messageInput = document.querySelector('#messageInput');
const messageForm = document.querySelector('#messageForm');
const messagesList = document.querySelector('#messages');
const emptyState = document.querySelector('#emptyState');
const statusLabel = document.querySelector('#status');
const serverStatus = document.querySelector('#serverStatus');
const presenceDot = document.querySelector('#presenceDot');
const onlineCount = document.querySelector('#onlineCount');
const messageCount = document.querySelector('#messageCount');
const mobileOnlineCount = document.querySelector('#mobileOnlineCount');
const nameStatus = document.querySelector('#nameStatus');
const charCount = document.querySelector('#charCount');

const sessionIdKey = 'atchat:session-id';
const savedName = localStorage.getItem('atchat:name');
let sessionId = localStorage.getItem(sessionIdKey);
let messageHistory = [];
let nameCheckTimer = null;
let events = null;

if (!sessionId) {
  sessionId = crypto.randomUUID();
  localStorage.setItem(sessionIdKey, sessionId);
}

if (savedName) {
  nameInput.value = savedName;
}

function getCurrentName() {
  return nameInput.value.trim();
}

function setStatus(text, state) {
  statusLabel.textContent = text;
  statusLabel.dataset.state = state;
}

function setServerStatus(text, connected) {
  serverStatus.textContent = text;
  presenceDot.dataset.state = connected ? 'ok' : 'warn';
}

function updatePresence({ onlineUsers, connectedTabs }) {
  const users = Number(onlineUsers) || 0;
  const tabs = Number(connectedTabs) || 0;
  const userLabel = users === 1 ? '1 person' : `${users} people`;
  const tabLabel = tabs === 1 ? '1 tab' : `${tabs} tabs`;

  onlineCount.textContent = String(users);
  mobileOnlineCount.textContent = `${userLabel} · ${tabLabel}`;
}

function updateMessageCount() {
  messageCount.textContent = String(messageHistory.length);
  emptyState.hidden = messageHistory.length > 0;
}

function scrollToBottom() {
  messagesList.scrollTop = messagesList.scrollHeight;
}

function dedupeMessages(messages) {
  const seen = new Set();
  const unique = [];

  for (const message of messages) {
    if (!message?.id || seen.has(message.id)) {
      continue;
    }

    seen.add(message.id);
    unique.push(message);
  }

  return unique;
}

function hasMessageId(id) {
  return messageHistory.some((message) => message.id === id);
}

function addMessage(message, { animate = true } = {}) {
  if (!message?.id || hasMessageId(message.id)) {
    return false;
  }

  messageHistory.push(message);
  renderMessage(message, { animate });
  updateMessageCount();
  scrollToBottom();
  return true;
}

async function refreshPresetName() {
  refreshNameButton.disabled = true;

  try {
    const response = await fetch(`/preset-name?sessionId=${encodeURIComponent(sessionId)}`);
    if (!response.ok) {
      throw new Error('Name request failed.');
    }

    const { name } = await response.json();
    nameInput.value = name;
    localStorage.setItem('atchat:name', name);
    setNameStatus('available', 'Available');
    replaceHistory(messageHistory);
    messageInput.focus();
  } catch (error) {
    setStatus('Name failed', 'error');
  } finally {
    refreshNameButton.disabled = false;
  }
}

function setNameStatus(state, text) {
  nameStatus.textContent = text;
  nameStatus.dataset.state = state;
}

async function checkNameAvailability() {
  const name = getCurrentName();

  if (!name) {
    setNameStatus('', '');
    return;
  }

  try {
    const response = await fetch(
      `/check-name?sessionId=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}`,
    );

    if (!response.ok) {
      return;
    }

    const { available } = await response.json();
    setNameStatus(available ? 'available' : 'taken', available ? 'Available' : 'Taken');
  } catch (error) {
    setNameStatus('', '');
  }
}

function scheduleNameCheck() {
  clearTimeout(nameCheckTimer);
  nameCheckTimer = setTimeout(checkNameAvailability, 350);
}

function formatTime(isoDate) {
  return new Intl.DateTimeFormat([], {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(isoDate));
}

function renderMessage(message, { animate = true } = {}) {
  const item = document.createElement('li');
  item.className = 'message';
  item.dataset.messageId = message.id;

  if (animate) {
    item.classList.add('is-entering');
  }

  if (message.name === getCurrentName()) {
    item.classList.add('is-own');
  }

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = message.name.slice(0, 1).toUpperCase();
  avatar.setAttribute('aria-hidden', 'true');

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const header = document.createElement('div');
  header.className = 'message-header';

  const name = document.createElement('strong');
  name.textContent = message.name;

  const time = document.createElement('time');
  time.dateTime = message.createdAt;
  time.textContent = formatTime(message.createdAt);

  const text = document.createElement('p');
  text.textContent = message.text;

  header.append(name, time);
  bubble.append(header, text);
  item.append(avatar, bubble);
  messagesList.append(item);

  if (animate) {
    requestAnimationFrame(() => {
      item.classList.remove('is-entering');
    });
  }
}

function replaceHistory(messages) {
  messageHistory = dedupeMessages(messages);
  messagesList.replaceChildren();

  for (const message of messageHistory) {
    renderMessage(message, { animate: false });
  }

  updateMessageCount();
  scrollToBottom();
}

function updateCharCount() {
  const length = messageInput.value.length;
  charCount.textContent = `${length} / 500`;
  charCount.dataset.state = length >= 480 ? 'warn' : '';
}

function connectEvents() {
  if (events) {
    events.close();
  }

  events = new EventSource(`/events?sessionId=${encodeURIComponent(sessionId)}`);

  events.addEventListener('open', () => {
    setStatus('Live', 'ok');
    setServerStatus('Server online', true);
  });

  events.addEventListener('history', (event) => {
    try {
      replaceHistory(JSON.parse(event.data));
    } catch (error) {
      setStatus('Sync failed', 'error');
    }
  });

  events.addEventListener('message', (event) => {
    try {
      const message = JSON.parse(event.data);
      addMessage(message);
    } catch (error) {
      setStatus('Sync failed', 'error');
    }
  });

  events.addEventListener('presence', (event) => {
    try {
      updatePresence(JSON.parse(event.data));
    } catch (error) {
      // Ignore malformed presence payloads.
    }
  });

  events.addEventListener('error', () => {
    if (events.readyState === EventSource.CONNECTING) {
      setStatus('Reconnecting', 'warn');
      setServerStatus('Reconnecting…', false);
      return;
    }

    setStatus('Disconnected', 'error');
    setServerStatus('Connection lost', false);
  });
}

refreshNameButton.addEventListener('click', refreshPresetName);

nameInput.addEventListener('input', () => {
  localStorage.setItem('atchat:name', nameInput.value.trim());
  replaceHistory(messageHistory);
  scheduleNameCheck();
});

nameInput.addEventListener('blur', checkNameAvailability);

messageInput.addEventListener('input', updateCharCount);

messageForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const text = messageInput.value.trim();
  if (!text) {
    return;
  }

  if (!getCurrentName()) {
    await refreshPresetName();
  }

  const submitButton = messageForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;

  try {
    const response = await fetch('/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: getCurrentName(),
        sessionId,
        text,
      }),
    });

    if (!response.ok) {
      const errorPayload = await response.json().catch(() => ({}));
      throw new Error(errorPayload.error || 'Message failed to send.');
    }

    const sentMessage = await response.json();
    addMessage(sentMessage);
    setStatus('Live', 'ok');
    setNameStatus('available', 'Available');
    messageInput.value = '';
    updateCharCount();
    messageInput.focus();
  } catch (error) {
    if (error.message === 'That name is already taken.') {
      setStatus('Name taken', 'error');
      setNameStatus('taken', 'Taken');
    } else {
      setStatus('Send failed', 'error');
    }
  } finally {
    submitButton.disabled = false;
  }
});

updateCharCount();
connectEvents();

if (!savedName) {
  refreshPresetName();
} else {
  checkNameAvailability();
}
