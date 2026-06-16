const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_MESSAGES = 100;

const clients = new Map();
const messages = [];
const issuedNames = new Set();
const sessionNamesById = new Map();
const sessionConnectionCounts = new Map();

const nameAdjectives = [
  'Bright',
  'Calm',
  'Clever',
  'Cosmic',
  'Fresh',
  'Golden',
  'Kind',
  'Lucky',
  'Neon',
  'Rapid',
  'Sharp',
  'Sunny',
];

const nameNouns = [
  'Badger',
  'Falcon',
  'Fox',
  'Koala',
  'Otter',
  'Panda',
  'Raven',
  'Tiger',
  'Wolf',
  'Wombat',
  'Yak',
  'Zebra',
];

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';

    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        request.destroy();
        reject(new Error('Request body is too large.'));
      }
    });

    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

function generatePresetName() {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const adjective = nameAdjectives[Math.floor(Math.random() * nameAdjectives.length)];
    const noun = nameNouns[Math.floor(Math.random() * nameNouns.length)];
    const suffix = Math.floor(100 + Math.random() * 900);
    const name = `${adjective}${noun}${suffix}`;

    if (!issuedNames.has(name)) {
      issuedNames.add(name);
      return name;
    }
  }

  const fallbackName = `Guest${Date.now().toString(36)}`;
  issuedNames.add(fallbackName);
  return fallbackName;
}

function removeIssuedNameIfUnused(name) {
  const normalized = name.toLowerCase();

  for (const existingName of sessionNamesById.values()) {
    if (existingName.toLowerCase() === normalized) {
      return;
    }
  }

  issuedNames.delete(name);
}

function releaseSessionName(sessionId) {
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanSessionId) {
    return;
  }

  const oldName = sessionNamesById.get(cleanSessionId);
  if (!oldName) {
    return;
  }

  sessionNamesById.delete(cleanSessionId);

  removeIssuedNameIfUnused(oldName);
}

function isNameTaken(name, sessionId) {
  const normalizedName = name.toLowerCase();
  const cleanSessionId = String(sessionId || '').trim();

  for (const [existingSessionId, existingName] of sessionNamesById) {
    if (existingSessionId !== cleanSessionId && existingName.toLowerCase() === normalizedName) {
      return true;
    }
  }

  return false;
}

function claimName(name, sessionId) {
  const cleanName = String(name || '').trim().slice(0, 32);
  const cleanSessionId = String(sessionId || '').trim();

  if (!cleanName) {
    return { error: 'Name is required.' };
  }

  if (isNameTaken(cleanName, cleanSessionId)) {
    return { error: 'That name is already taken.' };
  }

  const previousName = sessionNamesById.get(cleanSessionId);
  sessionNamesById.set(cleanSessionId, cleanName);
  issuedNames.add(cleanName);

  if (previousName && previousName !== cleanName) {
    removeIssuedNameIfUnused(previousName);
  }

  return { name: cleanName };
}

function createMessage({ name, sessionId, text }) {
  const cleanName = String(name || '').trim().slice(0, 32);
  const claimedName = claimName(cleanName, String(sessionId || ''));

  if (claimedName.error) {
    return { error: claimedName.error };
  }

  return {
    id: randomUUID(),
    name: claimedName.name,
    text: String(text || '').trim().slice(0, 500),
    createdAt: new Date().toISOString(),
  };
}

function getPresence() {
  return {
    connectedTabs: clients.size,
    onlineUsers: sessionConnectionCounts.size,
  };
}

function broadcast(eventName, payload) {
  const event = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;

  for (const client of clients.keys()) {
    client.write(event);
  }
}

function broadcastPresence() {
  broadcast('presence', getPresence());
}

function registerSessionConnection(sessionId) {
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanSessionId) {
    return;
  }

  sessionConnectionCounts.set(
    cleanSessionId,
    (sessionConnectionCounts.get(cleanSessionId) || 0) + 1,
  );
}

function unregisterSessionConnection(sessionId) {
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanSessionId) {
    return;
  }

  const nextCount = (sessionConnectionCounts.get(cleanSessionId) || 0) - 1;

  if (nextCount <= 0) {
    sessionConnectionCounts.delete(cleanSessionId);
    releaseSessionName(cleanSessionId);
    return;
  }

  sessionConnectionCounts.set(cleanSessionId, nextCount);
}

function handleEvents(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const sessionId = requestUrl.searchParams.get('sessionId') || '';

  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  clients.set(response, { sessionId });
  registerSessionConnection(sessionId);
  response.write(`event: history\ndata: ${JSON.stringify(messages)}\n\n`);
  response.write(`event: presence\ndata: ${JSON.stringify(getPresence())}\n\n`);
  broadcastPresence();

  request.on('close', () => {
    const clientMeta = clients.get(response);
    clients.delete(response);
    unregisterSessionConnection(clientMeta?.sessionId);
    broadcastPresence();
  });
}

async function handleMessagePost(request, response) {
  try {
    const body = await readRequestBody(request);
    const input = JSON.parse(body || '{}');
    const message = createMessage(input);

    if (message.error) {
      sendJson(response, 409, { error: message.error });
      return;
    }

    if (!message.text) {
      sendJson(response, 400, { error: 'Message text is required.' });
      return;
    }

    messages.push(message);
    if (messages.length > MAX_MESSAGES) {
      messages.shift();
    }

    broadcast('message', message);
    sendJson(response, 201, message);
  } catch (error) {
    sendJson(response, 400, { error: 'Invalid message payload.' });
  }
}

function handleNameGet(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const sessionId = requestUrl.searchParams.get('sessionId');

  if (sessionId) {
    releaseSessionName(sessionId);
  }

  const name = generatePresetName();

  if (sessionId) {
    sessionNamesById.set(sessionId, name);
    issuedNames.add(name);
  }

  sendJson(response, 200, { name });
}

function handleNameCheck(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const sessionId = requestUrl.searchParams.get('sessionId') || '';
  const name = requestUrl.searchParams.get('name') || '';
  const cleanName = String(name).trim().slice(0, 32);

  if (!cleanName) {
    sendJson(response, 400, { error: 'Name is required.' });
    return;
  }

  sendJson(response, 200, {
    available: !isNameTaken(cleanName, sessionId),
    name: cleanName,
  });
}

function serveStatic(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const relativePath = requestUrl.pathname === '/'
    ? 'index.html'
    : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relativePath);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (error, contents) => {
    if (error) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }

    const contentType = mimeTypes[path.extname(filePath)] || 'application/octet-stream';
    response.writeHead(200, { 'Content-Type': contentType });
    response.end(contents);
  });
}

const server = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url.startsWith('/events')) {
    handleEvents(request, response);
    return;
  }

  if (request.method === 'GET' && request.url.startsWith('/preset-name')) {
    handleNameGet(request, response);
    return;
  }

  if (request.method === 'GET' && request.url.startsWith('/check-name')) {
    handleNameCheck(request, response);
    return;
  }

  if (request.method === 'POST' && request.url === '/messages') {
    handleMessagePost(request, response);
    return;
  }

  if (request.method === 'GET') {
    serveStatic(request, response);
    return;
  }

  response.writeHead(405, { Allow: 'GET, POST' });
  response.end('Method not allowed');
});

server.listen(PORT, () => {
  console.log(`ATchat is running at http://localhost:${PORT}`);
});


