const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Pasta para salvar o vídeo da minissérie enviado pelo Admin
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp4';
    cb(null, 'previa-minisserie' + ext);
  }
});
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } }); // até 100MB

const CONFIG_FILE = path.join(__dirname, 'config.json');
const ORDERS_FILE = path.join(__dirname, 'orders.json');

const DEFAULT_CONFIG = {
  adminPassword: 'admin123',
  bunnyApiKey: '',
  splitUsername: 'carlosnk025',
  sendSplit100: true,
  lowtrackPixelId: '',
  lowtrackApiToken: '',
  deliveryUrl: 'https://t.me',
  productTitle: 'Meu Marido Bilionário Só Me Dá 9,90 Por Mês',
  productSubtitle: 'Ele achou que ela estava fingindo pela filha... Veja o que acontece logo após essa cena!',
  coverImageUrl: '',
  trailerVideoUrl: '',
  priceBasic: 5.90,
  priceVip: 14.90,
  priceBump: 5.00,
  bumpTitle: 'Pacote Extra: +50 Minisséries Virais em Alta',
  baseUrl: ''
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2));
    return DEFAULT_CONFIG;
  }
  return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) };
}

function saveConfig(newConfig) {
  const current = loadConfig();
  const updated = { ...current, ...newConfig };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(updated, null, 2));
  return updated;
}

function loadOrders() {
  if (!fs.existsSync(ORDERS_FILE)) {
    fs.writeFileSync(ORDERS_FILE, JSON.stringify([], null, 2));
    return [];
  }
  return JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8'));
}

function saveOrders(orders) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
}

async function notifyLowTrack(config, eventName, order) {
  if (!config.lowtrackApiToken) return;
  try {
    const payload = {
      event: eventName,
      transaction_id: order.transactionId,
      payment_method: 'pix',
      status: eventName === 'sale.approved' ? 'approved' : 'pending',
      amount: order.amount,
      customer: {
        name: order.customer.name,
        email: order.customer.email,
        phone: order.customer.phone,
        document: order.customer.cpf
      },
      products: order.items,
      tracking: order.tracking || {}
    };

    await fetch('https://lowtrack.com.br', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.lowtrackApiToken}`
      },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.error('Erro ao notificar LowTrack:', err.message);
  }
}

app.get('/api/public-config', (req, res) => {
  const cfg = loadConfig();
  res.json({
    lowtrackPixelId: cfg.lowtrackPixelId,
    productTitle: cfg.productTitle,
    productSubtitle: cfg.productSubtitle,
    coverImageUrl: cfg.coverImageUrl,
    trailerVideoUrl: cfg.trailerVideoUrl,
    priceBasic: Number(cfg.priceBasic),
    priceVip: Number(cfg.priceVip),
    priceBump: Number(cfg.priceBump),
    bumpTitle: cfg.bumpTitle
  });
});

app.post('/api/admin/login', (req, res) => {
  const cfg = loadConfig();
  if (req.body.password === cfg.adminPassword) {
    return res.json({ ok: true, config: cfg, orders: loadOrders() });
  }
  res.status(401).json({ ok: false, error: 'Senha incorreta' });
});

app.post('/api/admin/save', (req, res) => {
  const cfg = loadConfig();
  if (req.body.password !== cfg.adminPassword) {
    return res.status(401).json({ ok: false, error: 'Não autorizado' });
  }
  const { password, ...fields } = req.body;
  const updated = saveConfig(fields);
  res.json({ ok: true, config: updated });
});

// Upload direto do vídeo MP4 pelo Painel Admin
app.post('/api/admin/upload-video', upload.single('video'), (req, res) => {
  const cfg = loadConfig();
  if (req.headers['x-admin-password'] !== cfg.adminPassword) {
    return res.status(401).json({ ok: false, error: 'Não autorizado' });
  }
  if (!req.file) {
    return res.status(400).json({ ok: false, error: 'Nenhum arquivo de vídeo enviado' });
  }
  const videoUrl = `/uploads/${req.file.filename}?v=${Date.now()}`;
  saveConfig({ trailerVideoUrl: videoUrl });
  res.json({ ok: true, videoUrl });
});

app.post('/api/create-pix', async (req, res) => {
  const cfg = loadConfig();
  if (!cfg.bunnyApiKey) {
    return res.status(400).json({ error: 'Chave API da BunnyPay não configurada no /admin.html' });
  }

  const { name, email, phone, cpf, planType, hasBump, tracking } = req.body;
  const cleanCpf = String(cpf || '').replace(/\D/g, '');
  if (!name || cleanCpf.length !== 11) {
    return res.status(400).json({ error: 'Preencha seu nome completo e um CPF válido (11 números).' });
  }

  let total = planType === 'vip' ? Number(cfg.priceVip) : Number(cfg.priceBasic);
  const items = [
    {
      name: planType === 'vip' ? 'Catálogo VIP +3.200 Séries (Vitalício)' : `${cfg.productTitle} (300 Episódios)`,
      price: total,
      quantity: 1
    }
  ];

  if (hasBump) {
    const bumpVal = Number(cfg.priceBump);
    total = Number((total + bumpVal).toFixed(2));
    items.push({ name: cfg.bumpTitle, price: bumpVal, quantity: 1 });
  }

  const hostUrl = cfg.baseUrl || `${req.protocol}://${req.get('host')}`;
  const payload = {
    nome: name.trim(),
    cpf: cleanCpf,
    valor: total,
    descricao: items.map(i => i.name).join(' + '),
    postback: `${hostUrl}/api/webhook/bunnypay`
  };

  if (cfg.sendSplit100 && cfg.splitUsername) {
    payload.split = [{ username: cfg.splitUsername.trim(), percentage: 100 }];
  }

  try {
    const response = await fetch('https://bunnypag.com', {
      method: 'POST',
      headers: {
        'Apikey': cfg.bunnyApiKey.trim(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    if (!response.ok || !data.pix) {
      return res.status(400).json({ error: data.message || data.error || 'Erro ao gerar PIX na BunnyPay', details: data });
    }

    const order = {
      transactionId: String(data.id),
      status: 'PENDING',
      amount: total,
      pixCode: data.pix,
      planType,
      hasBump: !!hasBump,
      customer: { name, email, phone, cpf: cleanCpf },
      items,
      tracking: tracking || {},
      createdAt: new Date().toISOString()
    };

    const orders = loadOrders();
    orders.unshift(order);
    saveOrders(orders);

    await notifyLowTrack(cfg, 'sale.pending', order);

    res.json({
      transactionId: order.transactionId,
      pixCode: order.pixCode,
      amount: order.amount
    });
  } catch (err) {
    res.status(500).json({ error: 'Falha de comunicação com a BunnyPay: ' + err.message });
  }
});

app.post('/api/webhook/bunnypay', async (req, res) => {
  const cfg = loadConfig();
  const body = req.body || {};
  const txId = String(body.id || body.transaction_id || '');
  const status = String(body.status || '').toUpperCase();

  if (txId && (status === 'PAID' || status === 'APPROVED' || body.event === 'transaction.paid')) {
    const orders = loadOrders();
    const index = orders.findIndex(o => o.transactionId === txId);
    if (index !== -1 && orders[index].status !== 'PAID') {
      orders[index].status = 'PAID';
      orders[index].paidAt = new Date().toISOString();
      saveOrders(orders);
      await notifyLowTrack(cfg, 'sale.approved', orders[index]);
    }
  }
  res.json({ received: true });
});

app.get('/api/order-status/:id', (req, res) => {
  const cfg = loadConfig();
  const orders = loadOrders();
  const order = orders.find(o => o.transactionId === req.params.id);
  if (!order) return res.status(404).json({ status: 'NOT_FOUND' });

  res.json({
    status: order.status,
    deliveryUrl: order.status === 'PAID' ? cfg.deliveryUrl : null
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));

      
