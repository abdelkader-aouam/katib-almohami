const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let ME = null, DATA = { clients: [], cases: [], tasks: [], uploads: [] };
let calOffset = 0;

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'وقع مشكل');
  return j;
}
const dstr = (d) => d.toISOString().slice(0, 10);
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dstr(d); };
const clientName = (id) => (DATA.clients.find(c => c.id == id) || {}).name || '—';

async function loadAll() {
  for (const k of ['clients', 'cases', 'tasks', 'uploads']) DATA[k] = (await api('/api/' + k)).items;
  renderAll();
}
function showApp() {
  $('#authView').classList.add('hidden'); $('#appView').classList.remove('hidden'); $('#topbar').classList.remove('hidden');
  $('#who').textContent = ME.name + ' (' + ME.role + ')';
  if (ME.is_admin) $('#adminTab').classList.remove('hidden');
  switchTab('today'); loadAll();
}
function switchTab(t) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(el => el.classList.add('hidden'));
  $('#tab-' + t).classList.remove('hidden');
  if (t === 'admin') renderAdmin();
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => switchTab(b.dataset.tab));

function sessionsOn(date) {
  const out = [];
  DATA.cases.forEach(c => (c.sessions || []).forEach(s => { if (s === date) out.push(c); }));
  return out;
}
function renderAll() { renderToday(); renderPlanning(); renderCases(); renderClients(); renderDocs(); renderTasks(); }

function renderToday() {
  const days = [['اليوم', addDays(0)], ['غدا', addDays(1)], ['بعد غدا', addDays(2)]];
  let h = '<h2>اليوم</h2>';
  days.forEach(([label, date]) => {
    const ss = sessionsOn(date);
    h += `<div class="card"><h3>${label} — ${date}</h3>` +
      (ss.length ? ss.map(c => `<div class="item">⚖️ ملف ${esc(c.number)} — ${esc(clientName(c.clientId))}<br><span class="muted">${esc(c.courtType)} ${esc(c.court)}</span></div>`).join('') : '<p class="muted">ما كاينة حتى جلسة</p>') + '</div>';
  });
  const missing = [];
  DATA.cases.forEach(c => (c.checklist || []).forEach(x => { if (!x.done) missing.push({ c, x }); }));
  h += '<div class="card"><h3>📄 الوثائق الناقصة</h3>' +
    (missing.length ? missing.map(({ c, x }) => `<div class="item">${esc(x.label)} — ملف ${esc(c.number)} (${esc(clientName(c.clientId))})</div>`).join('') : '<p class="muted">كلشي كامل ✅</p>') + '</div>';
  const open = DATA.tasks.filter(t => !t.done);
  h += '<div class="card"><h3>✅ مهام مفتوحة: ' + open.length + '</h3></div>';
  $('#tab-today').innerHTML = h;
  const badge = $('#taskBadge');
  badge.textContent = open.length; badge.classList.toggle('hidden', !open.length);
}

function renderPlanning() {
  const now = new Date(); now.setMonth(now.getMonth() + calOffset);
  const y = now.getFullYear(), m = now.getMonth();
  const first = new Date(y, m, 1);
  let startDay = (first.getDay() + 6) % 7; // الاثنين أولاً
  const daysIn = new Date(y, m + 1, 0).getDate();
  let cells = '';
  for (let i = 0; i < startDay; i++) cells += '<td></td>';
  for (let d = 1; d <= daysIn; d++) {
    const date = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const evs = sessionsOn(date).map(c => `<div class="ev">⚖️ ${esc(c.number)} ${esc(clientName(c.clientId))}</div>`).join('') +
      DATA.tasks.filter(t => t.date === date && !t.done).map(t => `<div class="ev">✅ ${esc(t.title)}</div>`).join('');
    cells += `<td class="${date === addDays(0) ? 'today' : ''}"><b>${d}</b>${evs}</td>`;
    if ((startDay + d) % 7 === 0) cells += '</tr><tr>';
  }
  $('#tab-planning').innerHTML = `<h2>البلانينغ</h2>
    <div class="row"><button onclick="calOffset--;renderPlanning()">◀ الشهر اللي فات</button>
    <b style="text-align:center">${y}/${m + 1}</b>
    <button onclick="calOffset++;renderPlanning()">الشهر الجاي ▶</button></div>
    <table class="cal"><tr><th>الاثنين</th><th>الثلاثاء</th><th>الأربعاء</th><th>الخميس</th><th>الجمعة</th><th>السبت</th><th>الأحد</th></tr><tr>${cells}</tr></table>`;
}

function courtOptions(type, selected) {
  return (COURTS[type] || []).map(c => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}
function renderCases() {
  const types = Object.keys(COURTS);
  $('#tab-cases').innerHTML = `<h2>الملفات</h2>
  <div class="card"><h3>ملف جديد</h3>
    <select id="csClient">${DATA.clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('') || '<option value="">زيد كليان أولاً</option>'}</select>
    <div class="row"><select id="csType">${types.map(t => `<option>${t}</option>`).join('')}</select>
    <select id="csCourt">${courtOptions(types[0])}</select></div>
    <input id="csSearch" placeholder="قلب بالمدينة في المحاكم كاملين…">
    <div id="csSearchRes"></div>
    <input id="csNumber" placeholder="رقم الملف">
    <label>تاريخ الجلسة <input type="date" id="csSession"></label>
    <input id="csDocs" placeholder="الوثائق المطلوبة، مفصولة بفاصلة (مثال: بطاقة وطنية، عقد)">
    <textarea id="csNotes" placeholder="ملاحظات"></textarea>
    <button class="primary big" id="csAdd">زيد الملف</button></div>
  ${DATA.cases.map(c => `<div class="item"><h3>ملف ${esc(c.number)} — ${esc(clientName(c.clientId))}</h3>
    <div class="muted">${esc(c.courtType)} — ${esc(c.court)}</div>
    <div>الجلسات: ${(c.sessions || []).map(esc).join('، ') || '—'}</div>
    <div class="chk">${(c.checklist || []).map((x, i) => `<label><input type="checkbox" ${x.done ? 'checked' : ''} onchange="toggleDoc(${c.id},${i},this.checked)"> ${esc(x.label)}</label>`).join('')}</div>
    ${c.notes ? `<p>${esc(c.notes)}</p>` : ''}
    <div class="row"><input type="date" id="sess-${c.id}"><button onclick="addSession(${c.id})">زيد جلسة</button>
    <button class="danger" onclick="delItem('cases',${c.id})">مسح</button></div></div>`).join('')}`;
  $('#csType').onchange = e => { $('#csCourt').innerHTML = courtOptions(e.target.value); };
  $('#csSearch').oninput = e => {
    const q = e.target.value.trim(); if (!q) { $('#csSearchRes').innerHTML = ''; return; }
    const hits = [];
    Object.entries(COURTS).forEach(([t, list]) => list.forEach(c => { if (c.includes(q)) hits.push([t, c]); }));
    $('#csSearchRes').innerHTML = hits.slice(0, 30).map(([t, c]) =>
      `<button class="small" onclick="pickCourt('${t}','${esc(c)}')">${t} — ${esc(c)}</button>`).join(' ');
  };
  $('#csAdd').onclick = async () => {
    if (!$('#csClient').value) return alert('زيد كليان أولاً');
    await api('/api/cases', 'POST', {
      clientId: Number($('#csClient').value), courtType: $('#csType').value, court: $('#csCourt').value,
      number: $('#csNumber').value, sessions: $('#csSession').value ? [$('#csSession').value] : [],
      checklist: $('#csDocs').value.split(/[,،]/).map(s => s.trim()).filter(Boolean).map(label => ({ label, done: false })),
      notes: $('#csNotes').value
    }); loadAll();
  };
}
function pickCourt(type, court) { $('#csType').value = type; $('#csCourt').innerHTML = courtOptions(type, court); }
async function toggleDoc(caseId, i, done) {
  const c = DATA.cases.find(x => x.id === caseId); c.checklist[i].done = done;
  const { id, ...rest } = c; await api('/api/cases/' + caseId, 'PUT', rest); loadAll();
}
async function addSession(caseId) {
  const v = $('#sess-' + caseId).value; if (!v) return;
  const c = DATA.cases.find(x => x.id === caseId); c.sessions = [...(c.sessions || []), v].sort();
  const { id, ...rest } = c; await api('/api/cases/' + caseId, 'PUT', rest); loadAll();
}

function renderClients() {
  $('#tab-clients').innerHTML = `<h2>الكليان</h2>
  <div class="card"><h3>كليان جديد</h3>
    <input id="clName" placeholder="الاسم"><input id="clPhone" placeholder="رقم التيليفون" dir="ltr">
    <textarea id="clNotes" placeholder="ملاحظات"></textarea>
    <button class="primary big" id="clAdd">زيد الكليان</button></div>
  ${DATA.clients.map(c => {
    const phone = String(c.phone || '').replace(/\D/g, '');
    const intl = phone.startsWith('0') ? '212' + phone.slice(1) : phone;
    return `<div class="item"><h3>${esc(c.name)}</h3><div class="muted" dir="ltr">${esc(c.phone)}</div>
    ${c.notes ? `<p>${esc(c.notes)}</p>` : ''}
    <div class="row">${phone ? `<a class="btn" href="tel:${phone}">📞 اتصال</a><a class="btn wa" target="_blank" href="https://wa.me/${intl}">واتساب</a>` : ''}
    <button class="danger" onclick="delItem('clients',${c.id})">مسح</button></div></div>`;
  }).join('')}`;
  $('#clAdd').onclick = async () => {
    if (!$('#clName').value.trim()) return alert('دخل الاسم');
    await api('/api/clients', 'POST', { name: $('#clName').value, phone: $('#clPhone').value, notes: $('#clNotes').value }); loadAll();
  };
}

const TEMPLATES = [
  ['طلب تأجيل جلسة', 'إلى السيد رئيس {المحكمة}\nالموضوع: طلب تأجيل\nألتمس من جنابكم تأجيل ملف رقم {الملف} الخاص بالسيد(ة) {الكليان} إلى جلسة لاحقة قصد إعداد الدفاع.\nوتفضلوا بقبول فائق الاحترام.'],
  ['مذكرة جوابية', 'إلى السيد رئيس {المحكمة}\nملف رقم {الملف} — لفائدة {الكليان}\nأتشرف بأن أتقدم بهذه المذكرة الجوابية ملتمساً الحكم بما يلي: …'],
  ['طلب نسخة من الحكم', 'إلى السيد رئيس كتابة الضبط بـ{المحكمة}\nأطلب تسليمي نسخة من الحكم الصادر في ملف رقم {الملف} لفائدة {الكليان}.'],
  ['طلب تنفيذ حكم', 'إلى السيد رئيس {المحكمة}\nأطلب تنفيذ الحكم الصادر في ملف رقم {الملف} لفائدة {الكليان}.'],
  ['إنذار بالأداء', 'إنذار\nإلى السيد(ة) {الكليان}\nننذركم بأداء المبلغ المستحق داخل أجل … أيام من تاريخ التوصل، وإلا اضطررنا لسلوك المساطر القانونية.'],
  ['تصريح بالشرف', 'أنا الموقع أسفله {الكليان}، أصرح بشرفي أن …\nحرر بـ… بتاريخ …\nالإمضاء:'],
  ['وكالة', 'أنا الموقع أسفله {الكليان}، أوكل بموجب هذا … للقيام مقامي في …\nحرر بتاريخ … الإمضاء:'],
  ['شكاية', 'إلى السيد وكيل الملك لدى {المحكمة}\nالموضوع: شكاية\nأتقدم أنا {الكليان} بشكاية ضد … من أجل …'],
  ['طلب شهادة', 'إلى السيد …\nأطلب تسليمي شهادة … لفائدة {الكليان}. وتفضلوا بقبول الاحترام.'],
  ['عقد كراء (نموذج)', 'عقد كراء بين {الكليان} (المكري) و… (المكتري) حول المحل الكائن بـ… بمبلغ … درهم شهرياً ابتداء من …'],
  ['طلب خبرة', 'إلى السيد رئيس {المحكمة}\nملف رقم {الملف}\nألتمس الأمر بإجراء خبرة في الموضوع لفائدة {الكليان}.'],
  ['محضر معاينة (طلب)', 'إلى السيد رئيس {المحكمة}\nأطلب الانتقال للمعاينة بخصوص ملف رقم {الملف} لفائدة {الكليان}.']
];
function renderDocs() {
  $('#tab-docs').innerHTML = `<h2>الوثائق</h2>
  <div class="card"><h3>قالب جاهز للطباعة A4</h3>
    <select id="docTpl">${TEMPLATES.map((t, i) => `<option value="${i}">${t[0]}</option>`).join('')}</select>
    <select id="docCase">${DATA.cases.map(c => `<option value="${c.id}">ملف ${esc(c.number)} — ${esc(clientName(c.clientId))}</option>`).join('') || '<option value="">بلا ملف</option>'}</select>
    <button class="primary big" id="docPrint">🖨️ عمر واطبع</button>
    <p class="muted">القوالب نماذج للمساعدة، راجعها قبل الإيداع. الشهادات الرسمية كتخرج غير من الإدارة.</p></div>
  <div class="card"><h3>رفع صورة وثيقة عند الكليان</h3>
    <select id="upClient">${DATA.clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('') || '<option value="">زيد كليان أولاً</option>'}</select>
    <input type="file" id="upFile" accept="image/*">
    <button class="primary big" id="upBtn">رفع الصورة</button></div>
  ${DATA.uploads.map(u => `<div class="item"><h3>${esc(u.name)}</h3><div class="muted">${esc(clientName(u.clientId))}</div>
    <img class="thumb" src="${u.dataUrl}">
    <button class="danger" onclick="delItem('uploads',${u.id})">مسح</button></div>`).join('')}`;
  $('#docPrint').onclick = () => {
    const [title, body] = TEMPLATES[Number($('#docTpl').value)];
    const c = DATA.cases.find(x => x.id == $('#docCase').value) || {};
    const filled = body.replaceAll('{الكليان}', clientName(c.clientId)).replaceAll('{الملف}', c.number || '…')
      .replaceAll('{المحكمة}', c.court ? `المحكمة ${c.courtType} بـ${c.court}` : 'المحكمة …');
    $('#printArea').innerHTML = `<h2>${esc(title)}</h2>` + filled.split('\n').map(l => `<p>${esc(l)}</p>`).join('');
    window.print();
  };
  $('#upBtn').onclick = () => {
    const f = $('#upFile').files[0]; if (!f || !$('#upClient').value) return alert('اختار الكليان والصورة');
    const r = new FileReader();
    r.onload = async () => { await api('/api/uploads', 'POST', { clientId: Number($('#upClient').value), name: f.name, dataUrl: r.result }); loadAll(); };
    r.readAsDataURL(f);
  };
}

function renderTasks() {
  $('#tab-tasks').innerHTML = `<h2>المهام</h2>
  <div class="card"><h3>مهمة جديدة</h3>
    <input id="tkTitle" placeholder="شنو خاص يدار؟"><input type="date" id="tkDate">
    <button class="primary big" id="tkAdd">زيد مهمة</button></div>
  ${DATA.tasks.map(t => `<div class="item"><label style="font-size:20px"><input type="checkbox" style="width:auto;transform:scale(1.5)" ${t.done ? 'checked' : ''} onchange="toggleTask(${t.id},this.checked)">
    <span style="${t.done ? 'text-decoration:line-through' : ''}">${esc(t.title)}</span></label>
    <div class="muted">${esc(t.date || '')}</div>
    <div class="row"><button onclick="editTask(${t.id})">بدل</button><button class="danger" onclick="delItem('tasks',${t.id})">مسح</button></div></div>`).join('')}`;
  $('#tkAdd').onclick = async () => {
    if (!$('#tkTitle').value.trim()) return;
    await api('/api/tasks', 'POST', { title: $('#tkTitle').value, date: $('#tkDate').value, done: false }); loadAll();
  };
}
async function toggleTask(id, done) { const t = DATA.tasks.find(x => x.id === id); const { id: _i, ...r } = t; await api('/api/tasks/' + id, 'PUT', { ...r, done }); loadAll(); }
async function editTask(id) { const t = DATA.tasks.find(x => x.id === id); const v = prompt('المهمة', t.title); if (v === null) return; const { id: _i, ...r } = t; await api('/api/tasks/' + id, 'PUT', { ...r, title: v }); loadAll(); }
async function delItem(kind, id) { if (!confirm('متأكد بغيتي تمسح؟')) return; await api(`/api/${kind}/${id}`, 'DELETE'); loadAll(); }

async function renderAdmin() {
  if (!ME.is_admin) return;
  const { users } = await api('/api/admin/users');
  const st = { pending: '⏳ كيتسنى الموافقة', active: '✅ خدام', disabled: '🚫 محبوس' };
  $('#tab-admin').innerHTML = '<h2>الحسابات</h2>' + users.map(u => `<div class="item">
    <h3>${esc(u.name)} ${u.is_admin ? '(المدير)' : ''}</h3>
    <div class="muted">${esc(u.role)} — <span dir="ltr">${esc(u.username)}</span> — ${st[u.status]}</div>
    ${u.is_admin ? '' : `<div class="row">
      ${u.status !== 'active' ? `<button class="primary" onclick="adminAct(${u.id},'approve')">وافق / رجّع</button>` : `<button class="warn" onclick="adminAct(${u.id},'disable')">حبّس (ما خلصش)</button>`}
      <button onclick="adminReset(${u.id})">عاود كلمة السر</button>
      <button class="danger" onclick="adminAct(${u.id},'delete')">مسح</button></div>`}
  </div>`).join('');
}
async function adminAct(id, action) { if (action === 'delete' && !confirm('تمسح الحساب وخدمتو كاملة؟')) return; await api(`/api/admin/users/${id}/${action}`, 'POST', {}); renderAdmin(); }
async function adminReset(id) { const pw = prompt('كلمة سر جديدة (6 حروف على الأقل)'); if (!pw) return; await api(`/api/admin/users/${id}/reset`, 'POST', { password: pw }); alert('تبدلات'); }

// ---------- Auth ----------
const msg = (t) => { $('#authMsg').textContent = t; };
$('#loginBtn').onclick = async () => {
  try { const r = await api('/api/login', 'POST', { username: $('#liUser').value, password: $('#liPass').value }); ME = r.me; showApp(); }
  catch (e) { msg(e.message); }
};
$('#registerBtn').onclick = async () => {
  try { const r = await api('/api/register', 'POST', { name: $('#rgName').value, username: $('#rgUser').value, password: $('#rgPass').value, role: $('#rgRole').value }); msg(r.message); }
  catch (e) { msg(e.message); }
};
$('#setupBtn').onclick = async () => {
  try { await api('/api/setup', 'POST', { name: $('#suName').value, username: $('#suUser').value, password: $('#suPass').value }); init(); }
  catch (e) { msg(e.message); }
};
$('#logoutBtn').onclick = async () => { await api('/api/logout', 'POST', {}); location.reload(); };

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $('#installBtn').classList.remove('hidden'); });
$('#installBtn').onclick = async () => { if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; } };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

async function init() {
  const s = await api('/api/state');
  if (!s.hasAdmin) { $('#setupBox').classList.remove('hidden'); $('#loginBox').classList.add('hidden'); return; }
  if (s.me) { ME = s.me; showApp(); }
}
init();
