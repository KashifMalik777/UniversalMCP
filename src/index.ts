import express from "express";

const app = express();

const PORT = 3000;

app.get("/", (_, res) => {
    res.json({
        project: "UniversalMCP",
        status: "Running",
        version: "0.1.0"
    });
});

app.listen(PORT, () => {
    console.log(`🚀 UniversalMCP running at http://localhost:${PORT}`);
});