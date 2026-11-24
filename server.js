
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

const SUPABASE_URL = (process.env.SUPABASE_URL || "")
  .replace(/\/rest\/v1\/?$/, "")
  .replace(/\/+$/, "");

const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

function checkUserId(id) {
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

async function databaseRequest(path, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase settings missing");
  }

  const headers = {
    "Content-Type": "application/json",
    apikey: SUPABASE_KEY,
    ...options.headers
  };

  if (!SUPABASE_KEY.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + SUPABASE_KEY;
  }

  const response = await fetch(
    SUPABASE_URL + "/rest/v1/" + path,
    { ...options, headers }
  );

  if (!response.ok) {
    throw new Error("Supabase error: " + await response.text());
  }

  if (response.status === 204) return null;

  const result = await response.text();
  return result ? JSON.parse(result) : null;
}

async function loadMemory(userId) {
  const rows = await databaseRequest(
    "chat_memory?select=memory&user_id=eq." +
    encodeURIComponent(userId) + "&limit=1"
  );

  if (!rows?.length || !rows[0].memory) return [];

  try {
    const data = JSON.parse(rows[0].memory);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function saveMemory(userId, history) {
  await databaseRequest("chat_memory?on_conflict=user_id", {
    method: "POST",
    headers: {
      Prefer: "resolution=merge-duplicates,return=minimal"
    },
    body: JSON.stringify({
      user_id: userId,
      memory: JSON.stringify(history.slice(-100)),
      updated_at: new Date().toISOString()
    })
  });
}

function extractReply(data) {
  return (data.steps || [])
    .filter(step => step.type === "model_output")
    .flatMap(step => step.content || [])
    .filter(item => item.type === "text")
    .map(item => item.text || "")
    .join("\n")
    .trim();
}

app.get("/health", (req, res) => {
  res.json({ status: "online", app: "MY HELLO AI" });
});

// Load chat memory
app.get("/memory", async (req, res) => {
  try {
    const userId = req.query.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({ error: "Invalid user ID" });
    }

    const history = await loadMemory(userId);
    res.json({ history });
  } catch (error) {
    console.error("Memory error:", error.message);
    res.status(500).json({ error: "Memory loading failed" });
  }
});

// Delete memory
app.delete("/memory", async (req, res) => {
  try {
    const userId = req.query.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({ error: "Invalid user ID" });
    }

    await databaseRequest(
      "chat_memory?user_id=eq." + encodeURIComponent(userId),
      { method: "DELETE" }
    );

    res.json({ success: true });
  } catch (error) {
    console.error("Delete error:", error.message);
    res.status(500).json({ error: "Memory deletion failed" });
  }
});

// Main AI chat
app.post("/chat", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        reply: "Gemini API key missing. Check Render settings."
      });
    }

    const userId = req.body.userId;
    const message = typeof req.body.message === "string"
      ? req.body.message.trim()
      : "";

    const webSearch = req.body.webSearch === true;

    if (!checkUserId(userId)) {
      return res.status(400).json({
        reply: "User ID invalid."
      });
    }

    if (!message || message.length > 6000) {
      return res.status(400).json({
        reply: "Message empty hai ya bahut lamba hai."
      });
    }

    let history = await loadMemory(userId);

    // Browser history is a fallback only
    if (!history.length && Array.isArray(req.body.history)) {
      history = req.body.history;
    }

    history = history
      .filter(item =>
        item &&
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      )
      .slice(-30);

    const previousChat = history.map(item =>
      (item.role === "user" ? "User: " : "MY HELLO AI: ") +
      item.content
    ).join("\n");

    const prompt = `
You are MY HELLO AI, a helpful personal AI assistant.

IDENTITY:
- Your creator is Amjad.
- If asked who created MY HELLO AI, answer that Amjad created this application.
- Gemini is the AI model powering this application.
- Never claim that Google created this application.

BEHAVIOUR:
- Understand Hindi, Hinglish, Telugu and English.
- Reply naturally and clearly.
- Be helpful, accurate and friendly.
- Do not invent facts or memories.
- Use previous conversation when relevant.
- If you are uncertain, say so.
- If web search is enabled, use current search information where useful.
- Clearly distinguish current information from older knowledge.

PREVIOUS CONVERSATION:
${previousChat}

CURRENT USER MESSAGE:
${message}

Reply as MY HELLO AI:
`;

    const requestBody = {
      model: GEMINI_MODEL,
      input: prompt
    };

    // Google Search grounding
    if (webSearch) {
      requestBody.tools = [
        { type: "google_search" }
      ];
    }

    const response = await fetch(GEMINI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      body: JSON.stringify(requestBody)
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini error:", data);
      return res.status(500).json({
        reply: "Gemini API error. Render logs check karo."
      });
    }

    const reply = extractReply(data);

    if (!reply) {
      return res.status(500).json({
        reply: "AI se response nahi mila."
      });
    }

    const timestamp = new Date().toISOString();

    history.push(
      { role: "user", content: message, timestamp },
      { role: "assistant", content: reply, timestamp }
    );

    history = history.slice(-100);

    await saveMemory(userId, history);

    res.json({
      reply,
      webSearchUsed: webSearch
    });

  } catch (error) {
    console.error("Chat error:", error.message);

    res.status(500).json({
      reply: "Sorry, AI se connection nahi ho paya."
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("MY HELLO AI Advanced server running on " + PORT);
});
