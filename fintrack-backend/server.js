const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const mysql = require("mysql2");
const fs = require("fs");
const multer = require("multer");
const archiver = require("archiver");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST", "DELETE", "PUT"] }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname)));

const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname)
});
const upload = multer({ storage: storage });

const db = mysql.createConnection({
  host: "localhost",
  user: "root",
  password: "",
  database: "emc_fintrack"
});

db.connect((err) => {
  if (err) {
    console.error("Error connecting to MySQL database:", err);
  } else {
    console.log("Connected to MySQL database successfully!");
    db.query(`CREATE TABLE IF NOT EXISTS system_settings (
      setting_key VARCHAR(50) PRIMARY KEY,
      setting_value LONGTEXT
    )`);
  }
});

app.get("/", (req, res) => {
  const indexPath = path.join(__dirname, "index.html");
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send("index.html not found in root directory.");
  }
});

app.get("/favicon.ico", (req, res) => res.status(204).end());

app.get("/api/logo", (req, res) => {
  db.query("SELECT setting_value FROM system_settings WHERE setting_key = ?", ["system_logo"], (err, results) => {
    if (err || results.length === 0) return res.json({ success: true, logo: null });
    res.json({ success: true, logo: results[0].setting_value });
  });
});

app.post("/api/logo", (req, res) => {
  const logo = req.body.logo;
  const query = "INSERT INTO system_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = ?";
  db.query(query, ["system_logo", logo, logo], (err) => {
    if (err) return res.status(500).json({ success: false, message: err.message });
    res.json({ success: true });
  });
});

app.get("/api/announcements", (req, res) => {
  db.query("SELECT * FROM announcements ORDER BY id DESC", (err, results) => {
    if (err) return res.json([]);
    results.forEach(r => {
      // Suportahan pareho ang targetProgram at target_program para hindi magka-error
      if (!r.targetProgram && r.target_program) {
        r.targetProgram = r.target_program;
      }
      try { r.confirmations = JSON.parse(r.confirmations || "[]"); } catch(e) { r.confirmations = []; }
    });
    res.json(results);
  });
});

app.post("/api/announcements", (req, res) => {
  // Sinasalo ang iba't ibang posibleng pangalan ng field mula sa front-end
  const title = req.body.title;
  const body = req.body.body;
  const author = req.body.author;
  const targetProgram = req.body.targetProgram || req.body.target_program || req.body.program || "ALL";
  
  const query = "INSERT INTO announcements (title, body, author, targetProgram, date) VALUES (?, ?, ?, ?, NOW())";
  db.query(query, [title, body, author, targetProgram], (err, result) => {
    if (err) {
      console.error("ANNOUNCEMENT ERROR:", err);
      return res.status(500).json({ success: false, message: err.message });
    }
    io.emit("refresh_data");
    res.json({ success: true, id: result.insertId });
  });
});

app.post("/api/announcements/delete", (req, res) => {
  db.query("DELETE FROM announcements WHERE id = ?", [req.body.id], (err) => {
    if (err) return res.status(500).json({ success: false });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.get("/api/users", (req, res) => {
  db.query("SELECT * FROM users", (err, results) => {
    if (err) return res.json([]);
    res.json(results);
  });
});

app.post("/api/signup", (req, res) => {
  const { email, password, name, program, role } = req.body;
  const query = "INSERT INTO users (email, password, name, program, role, title, status) VALUES (?, ?, ?, ?, ?, ?, ?)";
  const title = role === "leader" ? "Student Leader" : "Student Member";
  db.query(query, [email, password, name, program, role, title, "Pending"], (err) => {
    if (err) return res.status(400).json({ success: false, message: "Email already registered or database error." });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.post("/api/users/status", (req, res) => {
  db.query("UPDATE users SET status = ? WHERE email = ?", [req.body.status, req.body.email], (err) => {
    if (err) return res.status(500).json({ success: false });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.post("/api/users/delete", (req, res) => {
  db.query("DELETE FROM users WHERE email = ?", [req.body.email], (err) => {
    if (err) return res.status(500).json({ success: false });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.get("/api/expenses", (req, res) => {
  db.query("SELECT * FROM expenses ORDER BY id DESC", (err, results) => {
    if (err) return res.json([]);
    res.json(results);
  });
});

app.post("/api/expenses", upload.single("receiptFile"), (req, res) => {
  const body = req.body || {};
  const id = body.id || "TRX-" + Date.now();
  const date = body.date || new Date().toISOString().slice(0, 10);
  const prog = body.prog || "BSIS";
  const cat = body.cat || "General";
  const orNum = body.orNum || "";
  const part = body.part || "";
  const amount = body.amount || 0;
  const status = body.status || "Pending";
  const receipt = req.file ? req.file.filename : null;

  const query = "INSERT INTO expenses (id, date, prog, cat, orNum, part, amount, status, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
  db.query(query, [id, date, prog, cat, orNum, part, amount, status, receipt], (err) => {
    if (err) {
      console.error("DETAILED EXPENSE ERROR:", err);
      return res.status(500).json({ success: false, message: err.message });
    }
    io.emit("refresh_data");
    res.json({ success: true, message: "Transaction saved successfully" });
  });
});

app.post("/api/expenses/status", (req, res) => {
  const { id, status } = req.body;
  db.query("UPDATE expenses SET status = ?, approved_at = NOW() WHERE id = ?", [status, id], (err) => {
    if (err) return res.status(500).json({ success: false });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.post("/api/expenses/delete", (req, res) => {
  const expenseId = req.body.id;
  db.query("DELETE FROM expenses WHERE id = ?", [expenseId], (err, result) => {
    if (err) {
      console.error("DELETE ERROR:", err);
      return res.status(500).json({ success: false, message: err.message });
    }
    io.emit("refresh_data");
    res.json({ success: true, message: "Deleted successfully" });
  });
});

app.post("/api/admin/reset-funds", (req, res) => {
  const prog = req.body.program;
  let query = "DELETE FROM expenses";
  let params = [];
  if (prog !== "ALL") {
    query += " WHERE prog = ?";
    params = [prog];
  }
  db.query(query, params, (err) => {
    if (err) return res.status(500).json({ success: false });
    io.emit("refresh_data");
    res.json({ success: true });
  });
});

app.get("/api/messages", (req, res) => {
  db.query("SELECT * FROM messages ORDER BY id DESC", (err, results) => {
    if (err) return res.json([]);
    res.json(results);
  });
});

app.post("/api/messages", (req, res) => {
  const { sender, recipient, text, time } = req.body || {};
  const msgTime = time || new Date().toLocaleTimeString();
  const query = "INSERT INTO messages (sender, recipient, text, time) VALUES (?, ?, ?, ?)";
  db.query(query, [sender, recipient, text, msgTime], (err, result) => {
    if (err) {
      console.error("MESSAGE ERROR:", err);
      return res.status(500).json({ success: false, message: err.message });
    }
    res.json({ success: true, message: { id: result.insertId, sender, recipient, text, time: msgTime } });
  });
});

app.post("/api/login", (req, res) => {
  const { email, password } = req.body || {};
  db.query("SELECT * FROM users WHERE email = ? AND password = ?", [email, password], (err, results) => {
    if (err) return res.status(500).json({ success: false });
    if (results.length > 0) {
      const user = results[0];
      if (user.status !== "Approved" && user.role !== "admin" && user.role !== "System Administrator") {
        return res.status(403).json({ success: false, message: "Account pending adviser approval." });
      }
      res.json({ success: true, user: user });
    } else {
      res.status(401).json({ success: false, message: "Invalid email or password." });
    }
  });
});

io.on("connection", (socket) => {
  socket.on("send_message", (data) => {
    io.emit("receive_message", data);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log("Server running on port " + PORT);
});
