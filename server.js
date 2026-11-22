
const express = require("express");
const cors = require("cors");
const OpenAI = require("openai");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));
const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

app.get("/", (req, res) => {
  res.send("MY HELLO AI is running!");
});

app.post("/chat", async (req, res) => {
  try {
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
  .map(item => ({
    role: item.role,
    content: item.content
  }));

const response = await client.responses.create({
  model: "gpt-5.5",
  instructions: "You are MY HELLO AI. Remember the conversation context provided and reply helpfully in simple language.",
  input: [
    ...safeHistory,
    { role: "user", content: message }
  ]
});

    res.json({
      reply: response.output_text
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
  console.log("MY HELLO AI started on port " + PORT);
});


