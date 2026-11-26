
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
const SEARCH_URL = "https://my-hello-search.onrender.com";

async function searchMyHello(query) {
  const url = SEARCH_URL + "/search?q=" +
    encodeURIComponent(query) + "&format=json";

  const response = await fetch(url, {
    headers: {
      "Accept": "application/json"
    }
  });

  console.log("SEARCH HTTP STATUS:", response.status);
  console.log("SEARCH CONTENT TYPE:", response.headers.get("content-type"));

  const text = await response.text();

  let data;

  try {
    data = JSON.parse(text);
  } catch {
    console.log("SEARCH RESPONSE:", text.slice(0, 500));
    throw new Error("Search response is not valid JSON");
  }

  console.log("SEARCH JSON KEYS:", Object.keys(data));
  console.log("SEARCH RAW RESULTS:", data.results?.length ?? "missing");

  return (data.results || []).slice(0, 5).map(item => ({
    title: item.title || "",
    url: item.url || "",
    content: item.content || ""
  }));
}

function checkUserId(id) {
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

function checkConversationId(id) {
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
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

 // ADVANCED SMART MEMORY FUNCTIONS

async function loadSmartMemories(userId) {
  return await databaseRequest(
    "smart_memories?select=id,memory_text,category,created_at,updated_at" +
    "&user_id=eq." + encodeURIComponent(userId) +
    "&order=updated_at.desc&limit=50"
  );
}

async function addSmartMemory(userId, memoryText, category) {
  return await databaseRequest("smart_memories", {
    method: "POST",
    headers: {
      Prefer: "return=representation"
    },
    body: JSON.stringify({
      user_id: userId,
      memory_text: memoryText,
      category: category || "general"
    })
  });
}

async function saveSmartMemorySafely(userId, memoryText, category) {
  if (!memoryText || memoryText.length > 300) {
    return false;
  }

  const existing = await loadSmartMemories(userId);

  const duplicate = existing.some(item =>
    item.memory_text.toLowerCase() === memoryText.toLowerCase()
  );

  if (duplicate) return false;

  await addSmartMemory(userId, memoryText, category);
  return true;
}

async function ownsConversation(conversationId, userId) {
  const rows = await databaseRequest(
    "conversations?select=id&id=eq." +
    encodeURIComponent(conversationId) +
    "&user_id=eq." + encodeURIComponent(userId) +
    "&limit=1"
  );

  return rows.length > 0;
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

// CREATE NEW CONVERSATION
app.post("/conversations", async (req, res) => {
  try {
    const userId = req.body.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({ error: "Invalid user ID" });
    }

    const rows = await databaseRequest("conversations", {
      method: "POST",
      headers: {
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        user_id: userId,
        title: "New Chat"
      })
    });

    res.json({ conversation: rows[0] });
  } catch (error) {
    console.error("Create conversation error:", error.message);
    res.status(500).json({ error: "Could not create conversation" });
  }
});

// LIST CONVERSATIONS
app.get("/conversations", async (req, res) => {
  try {
    const userId = req.query.userId;

    if (!checkUserId(userId)) {
      return res.status(400).json({ error: "Invalid user ID" });
    }

    const rows = await databaseRequest(
      "conversations?select=id,title,created_at,updated_at" +
      "&user_id=eq." + encodeURIComponent(userId) +
      "&order=updated_at.desc"
    );

    res.json({ conversations: rows });
  } catch (error) {
    console.error("List conversations error:", error.message);
    res.status(500).json({ error: "Could not load conversations" });
  }
});

// LOAD ONE CONVERSATION'S MESSAGES
app.get("/conversations/:id/messages", async (req, res) => {
  try {
    const userId = req.query.userId;
    const conversationId = req.params.id;

    if (!checkUserId(userId) || !checkConversationId(conversationId)) {
      return res.status(400).json({ error: "Invalid ID" });
    }

    if (!await ownsConversation(conversationId, userId)) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    const messages = await databaseRequest(
      "conversation_messages?select=id,role,content,created_at" +
      "&conversation_id=eq." + encodeURIComponent(conversationId) +
      "&user_id=eq." + encodeURIComponent(userId) +
      "&order=created_at.asc"
    );

    res.json({ messages });
  } catch (error) {
    console.error("Load messages error:", error.message);
    res.status(500).json({ error: "Could not load messages" });
  }
});

// DELETE ONE CONVERSATION
app.delete("/conversations/:id", async (req, res) => {
  try {
    const userId = req.query.userId;
    const conversationId = req.params.id;

    if (!checkUserId(userId) || !checkConversationId(conversationId)) {
      return res.status(400).json({ error: "Invalid ID" });
    }

    if (!await ownsConversation(conversationId, userId)) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    await databaseRequest(
      "conversations?id=eq." + encodeURIComponent(conversationId) +
      "&user_id=eq." + encodeURIComponent(userId),
      { method: "DELETE" }
    );

    res.json({ success: true });
  } catch (error) {
    console.error("Delete conversation error:", error.message);
    res.status(500).json({ error: "Could not delete conversation" });
  }
});

// LOAD OLD SMART MEMORY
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
// LOAD OLD SMART MEMORY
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
// DELETE OLD SMART MEMORY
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

// MAIN AI CHAT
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
    const conversationId = req.body.conversationId || null;

    if (!checkUserId(userId)) {
      return res.status(400).json({ reply: "User ID invalid." });
    }

    if (!message || message.length > 6000) {
      return res.status(400).json({
        reply: "Message empty hai ya bahut lamba hai."
      });
    }

    let history = [];

    // Separate history for each conversation
    if (conversationId) {
      if (!checkConversationId(conversationId)) {
        return res.status(400).json({
          reply: "Conversation ID invalid."
        });
      }

      if (!await ownsConversation(conversationId, userId)) {
        return res.status(404).json({
          reply: "Conversation not found."
        });
      }

      const messages = await databaseRequest(
        "conversation_messages?select=role,content,created_at" +
        "&conversation_id=eq." + encodeURIComponent(conversationId) +
        "&user_id=eq." + encodeURIComponent(userId) +
        "&order=created_at.asc"
      );

      history = messages.map(item => ({
        role: item.role,
        content: item.content
      })).slice(-30);

    } else {
      // Old chat memory remains supported
      history = await loadMemory(userId);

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
    }
// LOAD ADVANCED SMART MEMORIES
const smartMemories = await loadSmartMemories(userId);

const memoryContext = smartMemories.length
  ? smartMemories.map(item =>
      "- " + item.category + ": " + item.memory_text
    ).join("\n")
  : "No saved memories yet.";
    const previousChat = history.map(item =>
      (item.role === "user" ? "User: " : "MY HELLO AI: ") +
      item.content
    ).join("\n");
let searchContext = "Web search not requested.";

if (webSearch) {
  try {
    const results = await searchMyHello(message);
console.log("MY HELLO SEARCH results found:", results.length);
    searchContext = results.length
      ? results.map((item, index) =>
          `${index + 1}. ${item.title}\n${item.url}\n${item.content}`
        ).join("\n\n")
      : "No search results found.";
  } catch (error) {
    console.error("MY HELLO SEARCH error:", error.message);
    searchContext = "Web search is currently unavailable.";
  }
}
    const prompt = `
You are MY HELLO AI, a helpful personal AI assistant.
SAVED USER MEMORIES:
${memoryContext}
WEB SEARCH RESULTS:
${searchContext}
Use these results when relevant. Do not invent information or sources.
Use these memories only when relevant.
Do not invent memories.
If a memory seems outdated or uncertain, ask the user.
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
- If uncertain, say so.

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
// AUTOMATIC SMART MEMORY SAVE
if (
  message.toLowerCase().includes("remember") ||
  message.toLowerCase().includes("yaad rakhna") ||
  message.toLowerCase().includes("mujhe pasand hai") ||
  message.toLowerCase().includes("i like")
) {
  await saveSmartMemorySafely(
    userId,
    message,
    "personal"
  );
}
    if (!reply) {
      return res.status(500).json({
        reply: "AI se response nahi mila."
      });
    }

    const timestamp = new Date().toISOString();

    if (conversationId) {
      // Save messages in this conversation only
      await databaseRequest("conversation_messages", {
        method: "POST",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify([
          {
            conversation_id: conversationId,
            user_id: userId,
            role: "user",
            content: message
          },
          {
            conversation_id: conversationId,
            user_id: userId,
            role: "assistant",
            content: reply
          }
        ])
      });

      // Update title and last activity
      const title = message.slice(0, 45);

      await databaseRequest(
        "conversations?id=eq." + encodeURIComponent(conversationId) +
        "&user_id=eq." + encodeURIComponent(userId),
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            title,
            updated_at: timestamp
          })
        }
      );

    } else {
      // Preserve old Smart Memory behaviour
      history.push(
        { role: "user", content: message, timestamp },
        { role: "assistant", content: reply, timestamp }
      );

      await saveMemory(userId, history.slice(-100));
    }
res.json({
  reply,
  webSearchUsed: webSearch && !searchContext.includes("unavailable") &&
    searchContext !== "No search results found."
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
