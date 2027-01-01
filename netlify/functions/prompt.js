// 노아 AI Art 프롬프트 메이커 — Gemini 무료 API로 영어 영상 프롬프트를 다듬는 함수.
// 키는 Netlify 환경변수 GEMINI_API_KEY 에서만 읽습니다. 코드에 키를 넣지 마세요.

const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const MAX_IDEA_LENGTH = 300;
const MAX_FIELD_LENGTH = 40;

// 같은 IP 분당 제한 (함수 메모리 기준 best effort — 인스턴스가 바뀌면 초기화됨)
const RATE_LIMIT_PER_MINUTE = 10;
const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const windowStart = now - 60_000;
  const list = (hits.get(ip) || []).filter((t) => t > windowStart);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > RATE_LIMIT_PER_MINUTE;
}

function clean(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  };
}

function buildInstruction(input) {
  return [
    "You write short, simple English prompts for AI video generators.",
    "Turn the Korean idea below into ONE polished video prompt.",
    "",
    "Rules:",
    "- Write the prompt in English, short and simple. One paragraph, at most 90 words.",
    "- Describe the scene, the style, the mood, and the camera movement explicitly.",
    "- Keep the same character face and outfit throughout; say so in the prompt.",
    "- No halo. No text, letters, logos, or watermarks in the video.",
    "- Never name a real artist, studio, or brand. Describe the look with style keywords only.",
    "- Respect the requested aspect ratio and length.",
    "",
    "Idea (Korean): " + input.idea,
    "Style (Korean): " + input.style,
    "Mood (Korean): " + input.mood,
    "Camera (Korean): " + input.camera,
    "Aspect ratio: " + input.ratio,
    "Length: " + input.length,
    "",
    "Reply with JSON only, no markdown fences, in exactly this shape:",
    '{"title":"short Korean title","prompt":"the English video prompt","negative":"comma-separated English list of things to avoid, including: no halo, no text, no watermark","note":"one short friendly Korean sentence explaining the prompt"}',
  ].join("\n");
}

async function callGemini(model, apiKey, instruction) {
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: instruction }] }],
      generationConfig: {
        temperature: 0.8,
        maxOutputTokens: 600,
        responseMimeType: "application/json",
      },
    }),
  });
  if (!res.ok) {
    const err = new Error("Gemini " + model + " HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts &&
    data.candidates[0].content.parts.map((p) => p.text || "").join("");
  if (!text) throw new Error("Gemini empty response");
  return text;
}

function parseResult(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  const result = {
    title: clean(parsed.title, 80),
    prompt: clean(parsed.prompt, 1500),
    negative: clean(parsed.negative, 500),
    note: clean(parsed.note, 200),
  };
  if (!result.prompt) throw new Error("missing prompt");
  if (!result.title) result.title = "나의 영상";
  if (!result.negative) {
    result.negative =
      "no halo, no text, no letters, no watermark, no logo, no distorted hands, no extra fingers, no changing face, no changing outfit";
  }
  return result;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return json(405, { error: "POST만 받을 수 있어요." });
  }

  const ip =
    (event.headers && (event.headers["x-nf-client-connection-ip"] || event.headers["x-forwarded-for"])) ||
    "unknown";
  if (rateLimited(String(ip).split(",")[0].trim())) {
    return json(429, { error: "조금만 쉬었다가 다시 눌러 주세요." });
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return json(400, { error: "입력을 읽을 수 없어요." });
  }

  const input = {
    idea: clean(body.idea, MAX_IDEA_LENGTH),
    style: clean(body.style, MAX_FIELD_LENGTH) || "수채화",
    mood: clean(body.mood, MAX_FIELD_LENGTH) || "따뜻하게",
    camera: clean(body.camera, MAX_FIELD_LENGTH) || "가만히 고정",
    ratio: clean(body.ratio, MAX_FIELD_LENGTH) || "세로 9:16",
    length: clean(body.length, MAX_FIELD_LENGTH) || "약 30초",
  };
  if (!input.idea) {
    return json(400, { error: "아이디어를 한 줄 적어 주세요." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    // 키가 없으면 페이지가 규칙 조립으로 넘어가도록 503을 돌려준다.
    return json(503, { error: "아직 준비 중이에요." });
  }

  const instruction = buildInstruction(input);
  let lastError = null;
  for (const model of MODELS) {
    try {
      const text = await callGemini(model, apiKey, instruction);
      return json(200, parseResult(text));
    } catch (err) {
      lastError = err;
      // 모델 없음(404)·한도(429)면 다음 모델로 한 번 더 시도한다.
      if (err.status !== 404 && err.status !== 429) break;
    }
  }
  console.error("prompt function failed:", lastError && lastError.message);
  return json(502, { error: "프롬프트를 만들지 못했어요." });
};
