const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'litechat_data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const USERS_BY_NAME_DIR = path.join(DATA_DIR, 'users_by_name');
const DB_FILE = path.join(DATA_DIR, 'litechat_server_db.json');

[DATA_DIR, UPLOADS_DIR, USERS_BY_NAME_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

let store = {};
try {
    if (fs.existsSync(DB_FILE)) {
        store = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) || {};
    }
} catch (_) {
    store = {};
}

const MASTER_CFG_KEY = 'artifacts/litechat-custom/public/data/server_config/master';
if (!store[MASTER_CFG_KEY]) {
    store[MASTER_CFG_KEY] = {
        adminPin: 'admin786',
        panelTitle: '🛡️ Server & Admin Control Panel',
        panelSubtitle: '24/7 Cloud + Device Limit & Security Relay',
        panelDp: '',
        maintenanceMode: false,
        updatedAt: Date.now()
    };
}

function safeFolderName(name, chatId) {
    const cleanName = String(name || 'User').replace(/[^a-zA-Z0-9_\u0600-\u06FF -]/g, '').trim().replace(/\s+/g, '_') || 'User';
    return `${cleanName}_${chatId}`;
}

function rebuildNameWiseFolders() {
    try {
        const allKeys = Object.keys(store);
        const users = [];
        const logs = [];
        allKeys.forEach((k) => {
            if (k.includes('/global_users/')) users.push(store[k]);
            else if (k.includes('/activity_logs/')) logs.push(store[k]);
        });
        users.forEach((u) => {
            const uid = u.chatId || u._docId;
            if (!uid) return;
            const folderPath = path.join(USERS_BY_NAME_DIR, safeFolderName(u.name, uid));
            if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });
            const sameDeviceAccounts = u.deviceId
                ? users.filter((o) => o.deviceId === u.deviceId).map((o) => ({ name: o.name, chatId: o.chatId || o._docId, banned: Boolean(o.banned) }))
                : [];
            const userHistory = logs
                .filter((l) => l.userId === uid || (l.detail && l.detail.includes(uid)))
                .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
            fs.writeFileSync(path.join(folderPath, 'profile_and_history.json'), JSON.stringify({
                userName: u.name || 'User',
                uniqueId: uid,
                secretPin: u.secretPin || '',
                deviceId: u.deviceId || 'Unknown',
                sameDeviceAccounts,
                banned: Boolean(u.banned),
                banReason: u.banReason || '',
                history: userHistory
            }, null, 2), 'utf8');
        });
    } catch (_) {}
}

let saveTimer = null;
function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            fs.writeFileSync(DB_FILE, JSON.stringify(store, null, 2), 'utf8');
            rebuildNameWiseFolders();
        } catch (_) {}
    }, 250);
}

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));

function offloadBase64Media(data, req) {
    if (!data || typeof data !== 'object') return data;
    const copy = { ...data };
    const hostBase = `${req.protocol}://${req.get('host')}`;
    ['dp', 'mediaUrl', 'panelDp'].forEach((field) => {
        const val = copy[field];
        if (typeof val === 'string' && val.startsWith('data:')) {
            const match = val.match(/^data:([^;]+);base64,(.+)$/);
            if (match) {
                const mime = match[1];
                const b64 = match[2];
                const ext = mime.includes('png') ? 'png' : mime.includes('webm') ? 'webm' : mime.includes('ogg') ? 'ogg' : 'jpg';
                const fileName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
                fs.writeFileSync(path.join(UPLOADS_DIR, fileName), Buffer.from(b64, 'base64'));
                copy[field] = `${hostBase}/uploads/${fileName}`;
            }
        }
    });
    return copy;
}

app.get('/', (req, res) => {
    res.json({
        status: 'ONLINE',
        records: Object.keys(store).length,
        dashboard: `${req.protocol}://${req.get('host')}/dashboard`,
        serverTimePKT: new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' })
    });
});

app.get('/api/admin-control', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const allKeys = Object.keys(store);
    const users = allKeys.filter((k) => k.includes('/global_users/')).map((k) => store[k]);
    const devices = allKeys.filter((k) => k.includes('/banned_devices/')).map((k) => store[k]);
    const logs = allKeys.filter((k) => k.includes('/activity_logs/')).map((k) => store[k]).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    const config = store[MASTER_CFG_KEY] || { adminPin: 'admin786', panelTitle: '🛡️ Server & Admin Control Panel', panelSubtitle: '24/7 Cloud + Device Limit & Security Relay', panelDp: '' };

    const filteredUsers = users.filter((u) => {
        if (!q) return true;
        return String(u.name || '').toLowerCase().includes(q) ||
               String(u.chatId || u._docId || '').toLowerCase().includes(q) ||
               String(u.deviceId || '').toLowerCase().includes(q);
    }).map((u) => {
        const uid = u.chatId || u._docId;
        const devDoc = u.deviceId ? store[`artifacts/litechat-custom/public/data/banned_devices/${u.deviceId}`] : null;
        return {
            ...u,
            deviceBanned: Boolean(devDoc && devDoc.banned),
            deviceUnlimited: Boolean(devDoc && devDoc.allowUnlimitedAccounts),
            userLogs: logs.filter((l) => l.userId === uid || (l.detail && l.detail.includes(uid))).slice(0, 30)
        };
    });

    res.json({ config, users: filteredUsers, devices, totalUsers: users.length, totalLogs: logs.length });
});

app.post('/api/admin-control/config', (req, res) => {
    const clean = offloadBase64Media(req.body || {}, req);
    store[MASTER_CFG_KEY] = { ...(store[MASTER_CFG_KEY] || {}), ...clean, _docId: 'master', updatedAt: Date.now() };
    scheduleSave();
    res.json({ ok: true, config: store[MASTER_CFG_KEY] });
});

app.post('/api/admin-control/user-action', (req, res) => {
    const { action, chatId, deviceId, reason } = req.body || {};
    const uKey = `artifacts/litechat-custom/public/data/global_users/${chatId}`;
    const dKey = `artifacts/litechat-custom/public/data/banned_devices/${deviceId}`;
    if (action === 'toggle-ban-user' && store[uKey]) {
        const nextBan = !store[uKey].banned;
        store[uKey].banned = nextBan;
        store[uKey].banReason = nextBan ? (reason || 'Admin ne server se account suspend kar diya hai.') : '';
    } else if (action === 'delete-user' && store[uKey]) {
        delete store[uKey];
    } else if (action === 'toggle-ban-device' && deviceId) {
        const cur = store[dKey] || { deviceId };
        const nextDevBan = !cur.banned;
        store[dKey] = { ...cur, deviceId, banned: nextDevBan, reason: nextDevBan ? (reason || 'Admin ne server se device ban kar di hai.') : '', updatedAt: Date.now(), _docId: deviceId };
    } else if (action === 'toggle-unlimited-device' && deviceId) {
        const cur = store[dKey] || { deviceId };
        store[dKey] = { ...cur, deviceId, allowUnlimitedAccounts: !cur.allowUnlimitedAccounts, updatedAt: Date.now(), _docId: deviceId };
    }
    scheduleSave();
    res.json({ ok: true });
});

app.get('/api/backup', (req, res) => {
    res.setHeader('Content-Disposition', `attachment; filename="LiteChat_Full_Backup_${Date.now()}.json"`);
    res.json({ exportedAtPKT: new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' }), store });
});

app.post('/api/restore', (req, res) => {
    if (req.body && req.body.store && typeof req.body.store === 'object') {
        store = { ...store, ...req.body.store };
        scheduleSave();
        return res.json({ ok: true, records: Object.keys(store).length });
    }
    res.status(400).json({ error: 'Invalid backup file' });
});

app.get('/dashboard', (req, res) => {
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiteChat Master Server Control</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif}
  body{background:#0b1116;color:#f1f5f9;margin:0;padding:14px}
  .wrap{max-width:780px;margin:auto}
  .box{background:#152029;border:1px solid #243542;border-radius:20px;padding:16px;margin-bottom:14px}
  h2,h3{margin:0 0 8px 0}
  .sub{color:#94a3b8;font-size:12px;margin-bottom:12px}
  label{display:block;font-size:12px;color:#cbd5e1;margin:8px 0 4px;font-weight:600}
  input[type="text"],input[type="file"]{width:100%;padding:11px 13px;border-radius:12px;border:1px solid #2b3f4e;background:#0e171e;color:#fff;font-size:14px}
  .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
  .btn{padding:10px 15px;border-radius:12px;border:none;font-weight:700;font-size:13px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
  .green{background:#10b981;color:#03150e}
  .blue{background:#0284c7;color:#fff}
  .amber{background:#f59e0b;color:#180e02}
  .red{background:#e11d48;color:#fff}
  .gray{background:#22323f;color:#e2e8f0}
  .card{background:#101920;border:1px solid #22323f;border-radius:16px;padding:13px;margin-top:10px}
  .badge{display:inline-block;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:700;margin-left:5px}
  .log{background:#0b1116;padding:7px 10px;border-radius:10px;margin-top:6px;font-size:12px;border-left:3px solid #10b981}
  #toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:#10b981;color:#03150e;padding:10px 18px;border-radius:99px;font-weight:800;font-size:13px;display:none;z-index:99}
</style>
</head>
<body><div class="wrap">
  <div class="box" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px">
    <div>
      <h2 style="color:#34d399">🛡️ LiteChat Master Server</h2>
      <div class="sub" style="margin:0">Yahan se aap App ke Admin Panel, Users, Devices aur Backups ko control kar sakte hain</div>
    </div>
    <div class="row" style="margin:0">
      <a class="btn green" href="/api/backup">⬇️ Backup Download</a>
      <button class="btn amber" onclick="document.getElementById('resFile').click()">📥 Backup Add</button>
      <input type="file" id="resFile" accept=".json" style="display:none" onchange="restoreBackup(this)">
    </div>
  </div>
  <div class="box">
    <h3>🎛️ App Ke Admin Panel Ko Yahan Se Control Karein</h3>
    <div class="sub">Yahan jo Password (PIN), Naam ya DP lagayenge woh foran aap ki App ke Admin Panel par lag jayegi!</div>
    <label>🔐 Admin Panel Ka Password (Master PIN):</label>
    <input type="text" id="cfgPin" placeholder="e.g. admin786">
    <label>🏷️ Admin Panel Ka Title (Naam):</label>
    <input type="text" id="cfgTitle" placeholder="e.g. 🛡️ Server & Admin Control Panel">
    <label>📝 Admin Panel Ki Subtitle:</label>
    <input type="text" id="cfgSub" placeholder="e.g. 24/7 Cloud + Device Limit & Security Relay">
    <label>🖼️ Admin Panel Ki DP / Logo Badlein (Gallery se chunein):</label>
    <input type="file" id="cfgDpFile" accept="image/*" onchange="previewPanelDp(this)">
    <div id="dpPreviewWrap" style="margin-top:8px;display:none"><img id="dpPrevImg" style="width:54px;height:54px;border-radius:14px;object-fit:cover;border:2px solid #10b981"></div>
    <div class="row">
      <button class="btn green" onclick="saveAdminSettings()">✓ Admin Panel Settings Save Karein</button>
    </div>
  </div>
  <div class="box">
    <h3>📁 Users & Devices Control (Naam Se Search Karein)</h3>
    <div class="sub" id="statsLine">Loading...</div>
    <input type="text" id="searchBox" placeholder="User ka Naam, Number ID ya Device ID likhein..." oninput="loadDashboard()">
    <div id="usersList"></div>
  </div>
</div>
<div id="toast">Saved!</div>
<script>
let pendingPanelDp = null;
function showMsg(t){ const el=document.getElementById('toast'); el.textContent=t; el.style.display='block'; setTimeout(()=>el.style.display='none',2800); }
function previewPanelDp(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  const r = new FileReader();
  r.onload = e => { pendingPanelDp = e.target.result; document.getElementById('dpPrevImg').src = pendingPanelDp; document.getElementById('dpPreviewWrap').style.display='block'; };
  r.readAsDataURL(f);
}
async function saveAdminSettings(){
  const body = {
    adminPin: document.getElementById('cfgPin').value.trim(),
    panelTitle: document.getElementById('cfgTitle').value.trim(),
    panelSubtitle: document.getElementById('cfgSub').value.trim()
  };
  if(pendingPanelDp) body.panelDp = pendingPanelDp;
  await fetch('/api/admin-control/config', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
  pendingPanelDp = null;
  showMsg('✓ Admin Panel ki settings update ho gayin!');
  loadDashboard();
}
async function userAction(action, chatId, deviceId){
  await fetch('/api/admin-control/user-action', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ action, chatId, deviceId }) });
  showMsg('✓ Action mukammal ho gaya!');
  loadDashboard();
}
async function restoreBackup(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  const txt = await f.text();
  await fetch('/api/restore', { method:'POST', headers:{'Content-Type':'application/json'}, body: txt });
  showMsg('✓ Poora Backup restore ho gaya!');
  loadDashboard();
}
let firstLoad = true;
async function loadDashboard(){
  const q = document.getElementById('searchBox').value;
  const res = await fetch('/api/admin-control?q=' + encodeURIComponent(q));
  const d = await res.json();
  if(firstLoad && d.config){
    firstLoad = false;
    document.getElementById('cfgPin').value = d.config.adminPin || 'admin786';
    document.getElementById('cfgTitle').value = d.config.panelTitle || '';
    document.getElementById('cfgSub').value = d.config.panelSubtitle || '';
    if(d.config.panelDp){ document.getElementById('dpPrevImg').src = d.config.panelDp; document.getElementById('dpPreviewWrap').style.display='block'; }
  }
  document.getElementById('statsLine').textContent = 'Total Users: ' + d.totalUsers + ' • Total Chats & Logs: ' + d.totalLogs;
  const box = document.getElementById('usersList');
  if(!d.users.length){ box.innerHTML = '<p style="color:#94a3b8;font-size:13px">Abhi koi user nahi mila.</p>'; return; }
  box.innerHTML = d.users.map(u => \`
    <div class="card">
      <div>
        <strong style="font-size:15px">📁 \${u.name || 'User'}</strong>
        <span class="badge" style="background:#10b98126;color:#34d399">ID: \${u.chatId || u._docId}</span>
        \${u.banned ? '<span class="badge" style="background:#e11d4833;color:#fda4af">🚫 ACC BANNED</span>' : ''}
        \${u.deviceBanned ? '<span class="badge" style="background:#e11d4833;color:#fda4af">🚫 DEVICE BANNED</span>' : ''}
        \${u.deviceUnlimited ? '<span class="badge" style="background:#0284c733;color:#7dd3fc">🔓 UNLIMITED 2+</span>' : ''}
      </div>
      <div style="font-size:12px;color:#94a3b8;margin-top:5px">PIN: <b style="color:#fbbf24">\${u.secretPin || 'N/A'}</b> • Device: <b style="color:#38bdf8">\${u.deviceId || 'N/A'}</b></div>
      <div class="row">
        <button class="btn \${u.banned ? 'green' : 'amber'}" onclick="userAction('toggle-ban-user','\${u.chatId || u._docId}','\${u.deviceId || ''}')">\${u.banned ? '✅ Unban Account' : '⚠️ Ban Account'}</button>
        \${u.deviceId ? \`<button class="btn \${u.deviceUnlimited ? 'blue' : 'gray'}" onclick="userAction('toggle-unlimited-device','\${u.chatId || u._docId}','\${u.deviceId}')">\${u.deviceUnlimited ? '🔓 Unlimited ON' : '➕ Allow 2+'}</button>\` : ''}
        \${u.deviceId ? \`<button class="btn \${u.deviceBanned ? 'green' : 'red'}" onclick="userAction('toggle-ban-device','\${u.chatId || u._docId}','\${u.deviceId}')">\${u.deviceBanned ? '✅ Unban Device' : '🚫 Ban Device'}</button>\` : ''}
        <button class="btn gray" onclick="userAction('delete-user','\${u.chatId || u._docId}','\${u.deviceId || ''}')">🗑️ Delete</button>
      </div>
      <div style="margin-top:8px">\${(u.userLogs || []).slice(0, 10).map(l => \`<div class="log"><b>\${l.action}:</b> \${l.detail} <span style="color:#34d399">(\${l.dateStr || ''})</span></div>\`).join('') || '<small style="color:#64748b">Koi chat log nahi</small>'}</div>
    </div>
  \`).join('');
}
loadDashboard();
</script></body></html>`);
});

app.all(/^\/api\/store\/(.+)$/, (req, res) => {
    const rawPath = req.params[0].replace(/^\/+|\/+$/g, '');
    const segments = rawPath.split('/').filter(Boolean);
    const isDocumentPath = segments.length % 2 === 0;

    if (req.method === 'GET') {
        if (isDocumentPath) {
            const doc = store[rawPath];
            if (!doc) return res.status(404).json({ error: 'Not found' });
            return res.json(doc);
        } else {
            const prefix = rawPath + '/';
            const docs = [];
            Object.keys(store).forEach((key) => {
                if (key.startsWith(prefix) && !key.slice(prefix.length).includes('/')) docs.push(store[key]);
            });
            return res.json({ documents: docs });
        }
    }
    if (req.method === 'PATCH' || req.method === 'PUT') {
        if (!isDocumentPath) return res.status(400).json({ error: 'PATCH requires document path' });
        const docId = segments[segments.length - 1];
        const cleanData = offloadBase64Media(req.body || {}, req);
        store[rawPath] = { ...(store[rawPath] || {}), ...cleanData, _docId: docId };
        scheduleSave();
        return res.json(store[rawPath]);
    }
    if (req.method === 'POST') {
        const autoId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const docPath = isDocumentPath ? rawPath : `${rawPath}/${autoId}`;
        const docId = docPath.split('/').pop();
        const cleanData = offloadBase64Media(req.body || {}, req);
        store[docPath] = { ...cleanData, _docId: docId };
        scheduleSave();
        return res.json(store[docPath]);
    }
    if (req.method === 'DELETE') {
        if (store[rawPath]) { delete store[rawPath]; scheduleSave(); }
        return res.json({ deleted: true });
    }
    return res.status(405).json({ error: 'Method not allowed' });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ SERVER CHAL PADA HAI! Port: ${PORT}`);
});
