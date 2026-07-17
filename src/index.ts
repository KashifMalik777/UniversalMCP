import "dotenv/config";
import express, { Request, Response } from "express";

const app = express();

app.use(express.json());

app.get("/", (_req: Request, res: Response) => {
  res.json({
    name: "UniversalMCP",
    status: "running",
    version: "0.1.0",
  });
});

const PORT = 3000;