import path from 'node:path';
import { fileURLToPath } from 'node:url';

const configDirectory = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // 用 127.0.0.1 開的開發頁面也要能載入程式，不然畫面會沒有反應
  allowedDevOrigins: ['127.0.0.1'],
  turbopack: {
    root: path.resolve(configDirectory, '..'),
  },
};

export default nextConfig;
