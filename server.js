
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const SUPABASE_URL = (process.env.SUPABASE_URL || "")
  .replace(/\/rest\/v1\/?$/, "")
  .replace(/\/+$/, "");

const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function checkUserId(userId) {
  return typeof userId === "string" &&
    /^[0-9a-f-]{36}$/i.test(userId);
}

async function databaseRequest(path, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase environment variables missing");
  }

  const headers = {
    "Content-Type": "application/json",
    "apikey": SUPABASE_KEY,
    ...options.headers
  };

  // Legacy service_role keys are JWTs.
  // New sb_secret keys must not be sent as Bearer tokens.
  if (!SUPABASE_KEY.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + SUPABASE_KEY;
  }

  const response = await fetch(
    SUPABASE_URL + "/rest/v1/" + path,
    {
      ...options,
      headers
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error("Supabase error: " + error);
  }

  if (response.status === 204) return null;

  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

  const response = await fetch(
    SUPABASE_URL + "/rest/v1/" + path,
    {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_KEY,
        "Authorization": "Bearer " + SUPABASE_KEY,
        ...options.headers
      }
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error("Supabase error: " + error);
  }

  if (response.status === 204) return null;

  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function loadMemory(userId) {
  const rows = await databaseRequest(
    "chat_memory?select=memory&user_id=eq." +
    encodeURIComponent(userId) + "&limit=1"
  );

  if (!rows || !rows.length || !rows[0].memory) {
    return [];
  }

  try {
    const memory = JSON.parse(rows[0].memory);
    return Array.isArray(memory) ? memory : [];
  } catch {
    return [];
  }
}

async function saveMemory(userId, history) {
  await databaseRequest(
    "chat_memory?on_conflict=user_id",
    {
      method: "POST",
      headers: {
        "Prefer": "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify({
        user_id: userId,
        memory: JSON.stringify(history),
        updated_at: new Date().toISOString()
      })
    }
  );
}

app.get("/", (req, res) => {
  res.send("MY HELLO AI is running!");
});

// Load saved memory
app.get("/memory", async (req, res) => {
  try {
    const userId = req.query.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({
        error: "Invalid user ID"
      });
    }

    const history = await loadMemory(userId);

    res.json({ history });

  } catch (error) {
    console.error("Memory load error:", error.message);
    res.status(500).json({ error: "Memory load failed" });
  }
});

// Delete saved memory
app.delete("/memory", async (req, res) => {
  try {
    const userId = req.query.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({
        error: "Invalid user ID"
      });
    }

    await databaseRequest(
      "chat_memory?user_id=eq." + encodeURIComponent(userId),
      { method: "DELETE" }
    );

    res.json({ success: true });

  } catch (error) {
    console.error("Memory delete error:", error.message);
    res.status(500).json({ error: "Memory delete failed" });
  }
});

// AI chat with permanent memory
app.post("/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    const userId = req.body.userId;
    const message = req.body.message || "";

    if (!apiKey) {
      return res.status(500).json({
        reply: "Gemini API key missing."
      });
    }

    if (!checkUserId(userId)) {
      return res.status(400).json({
        reply: "User ID missing or invalid."
      });
    }

    if (!message.trim()) {
      return res.status(400).json({
        reply: "Please type a message."
      });
    }

    // Load permanent database memory
    let history = await loadMemory(userId);

    // Use browser history if database is empty
    if (history.length === 0 &&
        Array.isArray(req.body.history)) {
      history = req.body.history;
    }

    history = history
      .filter(item =>
        item &&
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      )
      .slice(-100);

    const safeHistory = history.slice(-30).map(item => {
      const role = item.role === "user"
        ? "User"
        : "MY HELLO AI";

      return role + ": " + item.content;
    });

    const prompt = [
      "You are MY HELLO AI.",
      "Reply helpfully and naturally.",
      "Understand Hindi, Telugu and English.",
      "Use the saved conversation to remember useful details.",
      "Do not invent memories.",
      "",
      "Previous conversation:",
      ...safeHistory,
      "User: " + message,
      "MY HELLO AI:"
    ].join("\n");

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          model: "gemini-3.5-flash-lite",
          input: prompt
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API Error:", data);
      return res.status(500).json({
        reply: "Gemini AI error. Check API settings."
      });
    }

    const reply = (data.steps || [])
      .filter(step => step.type === "model_output")
      .flatMap(step => step.content || [])
      .filter(item => item.type === "text")
      .map(item => item.text)
      .join("\n");

    if (!reply) {
      return res.status(500).json({
        reply: "AI did not return a response."
      });
    }

    // Save new conversation permanently
    history.push(
      { role: "user", content: message },
      { role: "assistant", content: reply }
    );

    history = history.slice(-100);

    await saveMemory(userId, history);

    res.json({ reply });

  } catch (error) {
    console.error("AI Error:", error.message);

    res.status(500).json({
      reply: "Sorry, AI se connection nahi ho paya."
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(
    "MY HELLO AI Smart Memory server started on port " + PORT
  );
});
