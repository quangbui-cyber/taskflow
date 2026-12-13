"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * Mục trên thanh bên. Trạng thái đang chọn do trang truyền vào; riêng các mục
 * dùng chung layout (Điều phối và Lịch) thì xét thêm đường dẫn hiện tại.
 */
export default function RailLink({
  href,
  label,
  icon,
  active,
  activePrefix,
  inactivePrefix,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  /** Đang chọn khi đường dẫn bắt đầu bằng tiền tố này. */
  activePrefix?: string;
  /** Không chọn khi đường dẫn bắt đầu bằng tiền tố này, dù trang báo đang chọn. */
  inactivePrefix?: string;
}) {
  const pathname = usePathname() ?? "";
  const isActive = activePrefix
    ? pathname.startsWith(activePrefix)
    : active && !(inactivePrefix && pathname.startsWith(inactivePrefix));

  return (
    <Link
      href={href}
      // Mỗi trang đích tự truy vấn Prisma riêng; tắt prefetch để thanh điều
      // hướng không kéo theo hàng loạt lần render ngầm.
      prefetch={false}
      aria-current={isActive ? "page" : undefined}
      className={`flex flex-col items-center gap-1 rounded-[10px] px-1 pb-2 pt-2.5 text-[11px] leading-tight transition-colors ${
        isActive
          ? "bg-brand-100 font-semibold text-brand-800 [&_svg]:text-current"
          : "text-zinc-700 hover:bg-brand-50 hover:text-zinc-950 [&_svg]:text-brand-700"
      }`}
    >
      {icon}
      <span className="text-center">{label}</span>
    </Link>
  );
}
