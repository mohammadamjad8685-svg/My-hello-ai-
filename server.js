

const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/", (req, res) => {
  res.send("MY HELLO AI is running!");
});

app.post("/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        reply: "Gemini API key missing. Please check Render Environment."
      });
    }

    const message = req.body.message || "";

    if (!message.trim()) {
      return res.status(400).json({
        reply: "Please type a message."
      });
    }

    const history = Array.isArray(req.body.history)
      ? req.body.history.slice(-20)
      : [];

    const safeHistory = history
      .filter(item =>
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      )
      .map(item => {
        const role = item.role === "user" ? "User" : "MY HELLO AI";
        return role + ": " + item.content;
      });

    const prompt = [
      "You are MY HELLO AI.",
      "Reply helpfully and naturally.",
      "Understand Hindi, Telugu and English.",
      "Remember the conversation context provided below.",
      "",
      "Conversation:",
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
        reply: "Gemini AI error. Please check API limits and settings."
      });
    }

    const reply = (data.steps || [])
      .filter(step => step.type === "model_output")
      .flatMap(step => step.content || [])
      .filter(item => item.type === "text")
      .map(item => item.text)
      .join("\n");

    res.json({
      reply: reply || "AI did not return a response."
    });

  } catch (error) {
    console.error("AI Error:", error.message);

    res.status(500).json({
      reply: "Sorry, AI se connection nahi ho paya."
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("MY HELLO AI Gemini server started on port " + PORT);
});


