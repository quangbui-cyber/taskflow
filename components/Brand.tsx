import Image from "next/image";
import { LogoHat } from "@/components/Seasonal";

export default function Brand({
  compact = false,
  large = false,
  festive = false,
}: {
  compact?: boolean;
  large?: boolean;
  festive?: boolean;
}) {
  const logoWidth = large ? 260 : compact ? 150 : 200;

  return (
    <span className="tf-brand relative flex min-w-0 items-center">
      {festive && <LogoHat />}
      <Image
        src="/creative-station-logo.png"
        width={logoWidth}
        height={Math.round((logoWidth * 370) / 1914)}
        alt="Creative Station"
        className="h-auto"
        loading="eager"
      />
    </span>
  );
}
