/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: ['127.0.0.1'], // 預設只信任 localhost，用 127.0.0.1 開會卡在「連線中」
  reactStrictMode: true,
};

export default nextConfig;
