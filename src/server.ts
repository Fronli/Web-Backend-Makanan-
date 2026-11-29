import express, { Request, Response } from 'express';
import 'dotenv/config';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mainRouter from './index';
import { errorHandler, notFoundHandler } from './middleware/error.middleware'
import { uploadRootDir } from './services/upload.service';
const PORT = process.env.PORT || 3000;

const app = express();
app.set('trust proxy', 1); 
// JSON for API payloads. File uploads use a raw body parser on their own route.
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5000',
  credentials: true,
}));
app.use(cookieParser());    

// Serves the files written by the upload service; keys are content-addressed by UUID.
app.use(
  '/uploads',
  express.static(uploadRootDir, {
    immutable: true,
    maxAge: '30d',
    index: false,
  }),
);

// Use the main router
app.use('/api/v1/', mainRouter);

// Basic API Test
app.get("/health", (req: Request, res: Response)=>{
    res.status(200).json({
        status: "OK",
        message: "AMAN BOS!"
    })
});

app.get("/", (req: Request, res: Response) => {
    res.send("Masuk bro!");
});

app.use(notFoundHandler);
app.use(errorHandler);

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});

