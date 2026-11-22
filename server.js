
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.send("MY HELLO AI is running!");
});

app.post("/chat", (req, res) => {
  const message = req.body.message || "";

  res.json({
    reply: "Namaste! Main MY HELLO AI hoon. Aapne kaha: " + message
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log("MY HELLO AI started on port " + PORT);
});

