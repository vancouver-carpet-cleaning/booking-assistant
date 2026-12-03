const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const OWNER_CODE = process.env.OWNER_CODE || 'vclean-owner-2026';

const DEFAULT_SETTINGS = {
  businessName: 'Vancouver Carpet Cleaning',
  openDays: [0, 1, 2, 3, 4, 5, 6],
  openTime: '00:00',
  closeTime: '23:59',
  slotMinutes: 60,
  services: [
    { id: 'carpet', nameEn: 'Carpet Cleaning', nameFa: 'شست‌وشوی موکت',
      items: [
        { id: 'room', labelEn: 'Room', labelFa: 'اتاق', unitPrice: 75 },
        { id: 'stairs', labelEn: 'Stairs', labelFa: 'پله', unitPrice: 5 },
        { id: 'hallway', labelEn: 'Hallway', labelFa: 'راهرو', unitPrice: 65 }
      ] },
    { id: 'rug', nameEn: 'Rug Cleaning', nameFa: 'شست‌وشوی قالی',
      items: [ { id: 'rug', labelEn: 'Rug', labelFa: 'قالی', unitPrice: 50 } ] },
    { id: 'sofa', nameEn: 'Sofa Cleaning', nameFa: 'شست‌وشوی مبل',
      items: [ { id: 'sofa', labelEn: 'Sofa', labelFa: 'مبل', unitPrice: 100 } ] }
  ],
  faq: [
    { qEn: 'What are your opening hours?', qFa: 'ساعت کاری شما چیه؟',
      aEn: 'We are open 24/7, every day of the week.', aFa: 'ما ۲۴ ساعته و هر روز هفته بازیم.' },
    { qEn: 'Which areas do you serve?', qFa: 'چه مناطقی رو پوشش می‌دید؟',
      aEn: 'We serve Vancouver and North Vancouver.', aFa: 'ونکوور و نورث ونکوور رو پوشش می‌دیم.' },
    { qEn: 'How long does cleaning take?', qFa: 'تمیزکاری چقدر طول می‌کشه؟',
      aEn: 'Most homes take 1–2 hours depending on the number of rooms.', aFa: 'بیشتر خونه‌ها بسته به تعداد اتاق ۱ تا ۲ ساعت طول می‌کشه.' },
    { qEn: 'Do I need to move furniture?', qFa: 'باید وسایل رو جابه‌جا کنم؟',
      aEn: 'No — we move light furniture for you.', aFa: 'نه — وسایل سبک رو خودمون جابه‌جا می‌کنیم.' },
    { qEn: 'How do I pay?', qFa: 'پرداخت چطوریه؟',
      aEn: 'Cash, card or e-transfer after the job is done.', aFa: 'نقد، کارت یا ای‌ترنسفر بعد از اتمام کار.' }
  ]
};

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!d.settings) d.settings = DEFAULT_SETTINGS;
    d.bookings = d.bookings || []; d.blocked = d.blocked || [];
    d.invoices = d.invoices || []; d.negotiations = d.negotiations || [];
    return d;
  } catch { return { settings: DEFAULT_SETTINGS, bookings: [], blocked: [], invoices: [], negotiations: [] }; }
}
let db = load();
function save() { fs.writeFile(DATA_FILE, JSON.stringify(db, null, 2), () => {}); }

function quote(selections) {
  // selections: [{serviceId, items:{itemId:qty}}]
  let total = 0; const parts = []; const names = [];
  for (const sel of selections || []) {
    const svc = db.settings.services.find(s => s.id === sel.serviceId);
    if (!svc) continue;
    let svcUsed = false;
    for (const [itemId, qtyRaw] of Object.entries(sel.items || {})) {
      const qty = Math.max(0, parseInt(qtyRaw, 10) || 0);
      if (!qty) continue;
      const item = svc.items.find(i => i.id === itemId);
      if (!item) continue;
      total += item.unitPrice * qty;
      parts.push(`${item.labelEn} × ${qty}`);
      svcUsed = true;
    }
    if (svcUsed) names.push(svc.nameEn);
  }
  return { total, details: parts.join(' / '), serviceName: names.join(' + ') };
}

function slotsFor(dateStr) {
  const s = db.settings;
  const d = new Date(dateStr + 'T12:00:00');
  if (!s.openDays.includes(d.getDay())) return [];
  const out = [];
  const [oh, om] = s.openTime.split(':').map(Number);
  const [ch, cm] = s.closeTime.split(':').map(Number);
  const start = oh * 60 + om, end = ch * 60 + cm;
  for (let t = start; t + s.slotMinutes <= end + (end === 23 * 60 + 59 ? 1 : 0); t += s.slotMinutes) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0');
    const mm = String(t % 60).padStart(2, '0');
    out.push(`${hh}:${mm}`);
  }
  return out;
}
function isTaken(date, time) {
  if (db.blocked.some(b => b.date === date && (b.time === time || b.time === 'ALL'))) return true;
  return db.bookings.some(b => b.date === date && b.time === time && b.status !== 'rejected');
}

// ---- public API ----
app.get('/api/settings', (req, res) => res.json(db.settings));
app.post('/api/quote', (req, res) => res.json(quote(req.body.selections)));
app.get('/api/availability', (req, res) => {
  const date = req.query.date;
  if (!date) return res.status(400).json({ error: 'date required' });
  const slots = slotsFor(date).map(time => ({ time, available: !isTaken(date, time) }));
  res.json({ date, slots });
});
app.post('/api/bookings', (req, res) => {
  const { selections, date, time, name, phone } = req.body || {};
  if (!date || !time || !name || !phone) return res.status(400).json({ ok: false, error: 'missing fields' });
  const q = quote(selections);
  if (!q.total) return res.status(400).json({ ok: false, error: 'nothing selected' });
  if (isTaken(date, time)) return res.json({ ok: false, error: 'taken' });
  const b = { id: crypto.randomBytes(4).toString('hex').toUpperCase(), tracking: 'VC-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    serviceName: q.serviceName, details: q.details, estimate: q.total, date, time, name, phone, status: 'pending', createdAt: Date.now() };
  db.bookings.push(b); save();
  res.json({ ok: true, booking: b });
});
app.get('/api/track', (req, res) => {
  const phone = (req.query.phone || '').trim();
  if (!phone) return res.status(400).json({ error: 'phone required' });
  res.json({
    bookings: db.bookings.filter(b => b.phone === phone),
    negotiations: db.negotiations.filter(n => n.phone === phone),
    invoices: db.invoices.filter(i => i.phone === phone)
  });
});
app.post('/api/negotiations', (req, res) => {
  const { selections, name, phone, offered } = req.body || {};
  const q = quote(selections);
  if (!q.total || !name || !phone || !(offered > 0)) return res.status(400).json({ ok: false, error: 'invalid' });
  const n = { id: crypto.randomBytes(4).toString('hex').toUpperCase(), serviceName: q.serviceName, details: q.details,
    quoted: q.total, offered: Number(offered), counter: null, name, phone, status: 'pending', createdAt: Date.now() };
  db.negotiations.push(n); save();
  res.json({ ok: true, negotiation: n });
});

// ---- owner API ----
function ownerAuth(req, res, next) {
  if ((req.headers['x-owner-code'] || req.query.code) !== OWNER_CODE) return res.status(401).json({ error: 'unauthorized' });
  next();
}
app.get('/api/owner/all', ownerAuth, (req, res) => res.json(db));
app.post('/api/owner/settings', ownerAuth, (req, res) => { db.settings = { ...db.settings, ...req.body }; save(); res.json({ ok: true }); });
app.post('/api/owner/booking-decision', ownerAuth, (req, res) => {
  const b = db.bookings.find(x => x.id === req.body.id);
  if (!b) return res.status(404).json({ error: 'not found' });
  b.status = req.body.decision === 'approve' ? 'approved' : 'rejected'; save(); res.json({ ok: true });
});
app.post('/api/owner/block', ownerAuth, (req, res) => {
  const { date, time, unblock } = req.body;
  if (unblock) db.blocked = db.blocked.filter(b => !(b.date === date && b.time === time));
  else if (!db.blocked.some(b => b.date === date && b.time === time)) db.blocked.push({ date, time });
  save(); res.json({ ok: true, blocked: db.blocked });
});
app.post('/api/owner/negotiation-decision', ownerAuth, (req, res) => {
  const n = db.negotiations.find(x => x.id === req.body.id);
  if (!n) return res.status(404).json({ error: 'not found' });
  if (req.body.decision === 'accept') n.status = 'accepted';
  else if (req.body.decision === 'decline') n.status = 'declined';
  else if (req.body.decision === 'counter') { n.status = 'countered'; n.counter = Number(req.body.counter); }
  save(); res.json({ ok: true });
});
app.post('/api/owner/invoices', ownerAuth, (req, res) => {
  const inv = { id: crypto.randomBytes(4).toString('hex').toUpperCase(), bookingId: req.body.bookingId || null,
    customer: req.body.customer || '', phone: req.body.phone || '', description: req.body.description || '',
    amount: Number(req.body.amount) || 0, status: 'unpaid', createdAt: Date.now() };
  db.invoices.push(inv); save(); res.json({ ok: true, invoice: inv });
});
app.post('/api/owner/invoice-status', ownerAuth, (req, res) => {
  const inv = db.invoices.find(x => x.id === req.body.id);
  if (!inv) return res.status(404).json({ error: 'not found' });
  inv.status = req.body.status; save(); res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Booking assistant listening on ' + PORT));
