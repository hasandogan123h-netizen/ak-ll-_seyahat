const express = require("express");
const cors = require("cors");
const dns = require("dns");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const mongoClient = process.env.MONGO_URI
  ? new MongoClient(process.env.MONGO_URI, {
      tls: true,
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10000,
    })
  : null;

let routesCollection = null;

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

function createYoutubeSearchUrl(place, location) {
  const query = `${place} ${location} gezi vlog`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(
    query
  )}`;
}

app.get("/", (req, res) => {
  res.json({
    status: "success",
    message: "Akıllı Seyahat Planlama Asistanı Backend çalışıyor.",
  });
});

async function connectMongoDB() {
  if (!process.env.MONGO_URI) {
    console.warn("MONGO_URI eksik, MongoDB bağlantısı atlandı.");
    return;
  }

  try {
    await mongoClient.connect();
    routesCollection = mongoClient.db("travel_ai_db").collection("routes");
    console.log("MongoDB bağlantısı başarılı.");
  } catch (error) {
    console.error("MongoDB bağlantı hatası:", error);
  }
}

app.post("/rota-olustur", async (req, res) => {
  const { location, budget, duration, mood } = req.body;

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({
      status: "error",
      message: "Gemini API key eksik.",
    });
  }

  if (!location || !budget || !duration || !mood) {
    return res.status(400).json({
      status: "error",
      message: "location, budget, duration ve mood alanları zorunludur.",
    });
  }

  const numericBudget = Number(budget);

  if (Number.isNaN(numericBudget)) {
    return res.status(400).json({
      status: "error",
      message: "budget sayısal bir değer olmalıdır.",
    });
  }

  const model = genAI.getGenerativeModel({
    model: "gemini-2.5-flash-lite",
  });

  const prompt = `
Sen profesyonel bir akıllı seyahat planlama asistanısın.

Kullanıcı bilgileri:
- Lokasyon: ${location}
- Bütçe: ${numericBudget} TL
- Süre: ${duration}
- Ruh hali: ${mood}

Kurallar:
- Kullanıcının verdiği lokasyona göre gerçekçi bir gezi rotası üret.
- Bütçe ${numericBudget} TL'yi aşmasın.
- Süre bilgisine uygun olacak şekilde saat saat plan oluştur.
- Ruh haline uygun mekanlar öner.
- 5 veya 7 durak öner.
- Duraklar arası yürüyüş/ulaşım mesafesi mantıklı ve düşük olsun.
- Her timeline elemanında distance_to_next alanı mutlaka olsun.
- distance_to_next bir sonraki durağa yaklaşık mesafeyi göstersin.
- Son durak için distance_to_next değeri "Son durak" olsun.
- Cevap sadece geçerli JSON olsun.
- JSON dışında açıklama, markdown, üç tırnak veya ekstra metin yazma.

Cevap formatı kesinlikle şu yapıda olsun:

{
  "status": "success",
  "route_info": {
    "title": "Rota başlığı",
    "total_cost": 0,
    "location": "${location}",
    "budget": ${numericBudget},
    "duration": "${duration}",
    "mood": "${mood}"
  },
  "timeline": [
    {
      "time": "10:00",
      "place": "Mekan adı",
      "cost": 0,
      "description": "Kısa açıklama",
      "distance_to_next": "1.2 km"
    }
  ]
}
`;

  try {
    const result = await model.generateContent(prompt);
    const rawResponse = result.response.text();

    const cleanedResponse = rawResponse
      .replace(/```json/gi, "")
      .replace(/```/g, "")
      .trim();

    try {
      const parsedResponse = JSON.parse(cleanedResponse);

      if (
        !parsedResponse.status ||
        !parsedResponse.route_info ||
        !parsedResponse.timeline ||
        !Array.isArray(parsedResponse.timeline)
      ) {
        return res.status(500).json({
          status: "error",
          rawResponse,
        });
      }

      parsedResponse.timeline = parsedResponse.timeline.map((stop, index) => {
        const place = stop.place || "Mekan";

        return {
          ...stop,
          distance_to_next:
            stop.distance_to_next ||
            (index === parsedResponse.timeline.length - 1
              ? "Son durak"
              : "Yaklaşık mesafe"),
          youtube_search_url: createYoutubeSearchUrl(place, location),
        };
      });

      if (routesCollection) {
        try {
          await routesCollection.insertOne({
            request: {
              location,
              budget: numericBudget,
              duration,
              mood,
            },
            route_info: parsedResponse.route_info || {},
            timeline: parsedResponse.timeline,
            createdAt: new Date(),
          });

          console.log("Rota MongoDB routes koleksiyonuna kaydedildi.");
        } catch (mongoError) {
          console.error("MongoDB kayıt hatası:", mongoError);
        }
      } else if (!process.env.MONGO_URI) {
        console.warn("MONGO_URI eksik, MongoDB kaydı atlandı.");
      }

      return res.json(parsedResponse);
    } catch (parseError) {
      return res.status(500).json({
        status: "error",
        rawResponse,
      });
    }
  } catch (error) {
    console.error("Gemini API Hatası:", error);

    return res.status(500).json({
      status: "error",
      message: "Gemini API isteği başarısız oldu.",
    });
  }
});

connectMongoDB();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backend sunucusu http://0.0.0.0:${PORT} adresinde çalışıyor.`);
});