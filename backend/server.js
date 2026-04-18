/**
 * PHOTOBOOK IA - Backend Server
 * Generación de fotos con IA usando OpenAI DALL-E 3
 * Stack: Express.js + Multer + OpenAI API
 */

require('dotenv').config();
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const FormData = require('form-data');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const axios = require('axios');
const OpenAI = require('openai').default;

// Configuración
const app = express();
const PORT = process.env.PORT || 3001;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const OUTPUT_DIR = path.join(__dirname, 'outputs');

// Crear directorios si no existen
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// Inicializar OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb' }));

// Configurar multer para manejo de archivos
const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}.jpg`;
    cb(null, uniqueName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Solo se permiten imágenes'));
    }
    cb(null, true);
  },
});

// Rate limiting simple (en producción usar redis)
const requestCache = new Map();
const RATE_LIMIT = 10; // Máximo 10 requests por IP por hora
const RATE_WINDOW = 60 * 60 * 1000; // 1 hora

function checkRateLimit(ip) {
  const now = Date.now();
  if (!requestCache.has(ip)) {
    requestCache.set(ip, []);
  }

  const requests = requestCache.get(ip).filter((time) => now - time < RATE_WINDOW);
  if (requests.length >= RATE_LIMIT) {
    return false;
  }

  requests.push(now);
  requestCache.set(ip, requests);
  return true;
}

// Función para generar el prompt según el tema
function generatePrompt(userImagePath, theme = 'mario') {
  const prompts = {
    mario: `A vibrant photo composition where the person in the uploaded photo is surrounded by iconic Super Mario Bros characters (Mario, Luigi, Bowser, Princess Peach, Toads) in a colorful Mushroom Kingdom setting. The background has green pipes, coins, question mark boxes, and brick blocks. Professional photo editing, cinematic lighting, fun and playful atmosphere, 4K quality.`,
    halloween: `A spooky Halloween photo where the person is surrounded by friendly Halloween elements: jack-o-lanterns, ghosts, bats, cobwebs, witches on broomsticks. Dark atmospheric background with autumn colors (orange, purple, black). Professional photo editing, cinematic lighting, Halloween aesthetic.`,
    superhero: `A superhero photo where the person is transformed with superhero elements: cape, mask, comic-style action poses, city skyline background, comic book style effects with "POW" and "BAM" text. Professional photo editing, dynamic lighting, comic book aesthetic.`,
    neon: `A cyberpunk neon photo where the person is surrounded by glowing neon signs, holographic effects, futuristic elements, and vibrant color palettes (purple, pink, cyan, green). Rainy cyberpunk city background. Professional photo editing, dramatic lighting, high contrast.`,
  };

  return prompts[theme] || prompts.mario;
}

// Función para conectar con OpenAI (requiere descripción de imagen)
async function generateImageWithAI(imageUrl, theme = 'mario') {
  try {
    const prompt = generatePrompt(imageUrl, theme);

    const response = await openai.images.generate({
      model: 'dall-e-3',
      prompt: prompt,
      n: 1,
      size: '1024x1024',
      quality: 'hd',
    });

    return response.data[0].url;
  } catch (error) {
    console.error('Error en OpenAI:', error);
    throw new Error(`Error al generar imagen con IA: ${error.message}`);
  }
}

// Función para descargar imagen desde URL
async function downloadImageFromUrl(url) {
  try {
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'arraybuffer',
    });

    const imagePath = path.join(OUTPUT_DIR, `ai-${Date.now()}.png`);
    fs.writeFileSync(imagePath, response.data);
    return imagePath;
  } catch (error) {
    console.error('Error descargando imagen:', error);
    throw error;
  }
}

// ENDPOINTS

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', message: 'Photobook API funcionando' });
});

// Endpoint principal: Recibir foto y generar versión con IA
app.post('/api/generate', upload.single('photo'), async (req, res) => {
  try {
    // Rate limiting
    const clientIp = req.ip || req.connection.remoteAddress;
    if (!checkRateLimit(clientIp)) {
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Espera 1 hora.',
      });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No se envió imagen' });
    }

    const theme = req.body.theme || 'mario';
    const uploadedImagePath = req.file.path;

    console.log(`📸 Procesando imagen: ${req.file.filename}`);
    console.log(`🎨 Tema seleccionado: ${theme}`);

    // Optimizar imagen original (reducir tamaño para IA)
    const optimizedImagePath = path.join(
      UPLOAD_DIR,
      `optimized-${Date.now()}.jpg`
    );
    await sharp(uploadedImagePath)
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toFile(optimizedImagePath);

    // Generar imagen con IA (usando URL si es posible, o descripción)
    console.log('🤖 Generando imagen con IA...');
    const aiImageUrl = await generateImageWithAI(optimizedImagePath, theme);

    // Descargar imagen generada por IA
    const localAiImagePath = await downloadImageFromUrl(aiImageUrl);

    // Limpiar archivos temporales
    fs.unlinkSync(uploadedImagePath);
    fs.unlinkSync(optimizedImagePath);

    // Convertir imagen a URL compartible (en este caso devolvemos URL de OpenAI directamente)
    // En producción, subirías a S3/Cloudinary
    const shareUrl = aiImageUrl;
    const localPath = localAiImagePath;

    res.json({
      success: true,
      message: 'Imagen generada exitosamente',
      data: {
        originalImage: req.file.filename,
        aiImage: shareUrl,
        localPath: localPath,
        theme: theme,
        timestamp: new Date(),
        shareLinks: {
          direct: shareUrl,
          download: `/api/download/${path.basename(localPath)}`,
          // En producción agregar links a redes sociales con parámetros de compartir
        },
      },
    });
  } catch (error) {
    console.error('❌ Error en /api/generate:', error);
    res.status(500).json({
      error: error.message,
      details: error.stack,
    });
  }
});

// Endpoint para descargar imagen generada
app.get('/api/download/:filename', (req, res) => {
  try {
    const filepath = path.join(OUTPUT_DIR, req.params.filename);

    if (!fs.existsSync(filepath)) {
      return res.status(404).json({ error: 'Imagen no encontrada' });
    }

    res.download(filepath, (err) => {
      if (err) {
        console.error('Error descargando:', err);
        res.status(500).json({ error: 'Error al descargar' });
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Endpoint para temas disponibles
app.get('/api/themes', (req, res) => {
  res.json({
    themes: [
      { id: 'mario', name: 'Super Mario Bros', emoji: '🍄' },
      { id: 'halloween', name: 'Halloween', emoji: '👻' },
      { id: 'superhero', name: 'Superhéroe', emoji: '🦸' },
      { id: 'neon', name: 'Cyberpunk Neon', emoji: '⚡' },
    ],
  });
});

// Endpoint para estadísticas (opcional)
app.get('/api/stats', (req, res) => {
  const uploadCount = fs.readdirSync(UPLOAD_DIR).length;
  const outputCount = fs.readdirSync(OUTPUT_DIR).length;

  res.json({
    stats: {
      uploadedImages: uploadCount,
      generatedImages: outputCount,
      rateLimitActive: true,
      maxRequestsPerHour: RATE_LIMIT,
    },
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('🔴 Error global:', err);
  res.status(err.status || 500).json({
    error: err.message,
    type: err.name,
  });
});

// Iniciar servidor
app.listen(PORT, () => {
  console.log(`✅ Photobook Backend corriendo en http://localhost:${PORT}`);
  console.log(`📁 Uploads: ${UPLOAD_DIR}`);
  console.log(`📁 Outputs: ${OUTPUT_DIR}`);
  console.log(`🔑 OpenAI API Key: ${process.env.OPENAI_API_KEY ? '✓ Configurada' : '✗ NO configurada'}`);
});
