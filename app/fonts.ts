import { Be_Vietnam_Pro } from "next/font/google";

// Tự host font Be Vietnam Pro qua next/font để tối ưu dấu tiếng Việt và tuân thủ CSP font-src 'self'.
export const beVietnamPro = Be_Vietnam_Pro({
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-be-vietnam",
  display: "swap",
});
