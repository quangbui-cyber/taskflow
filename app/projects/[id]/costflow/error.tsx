"use client";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Presentation";

export default function CostFlowError({ retry }: { error: unknown; retry: () => void }) {
  return <div className="tf-module-page"><Alert tone="danger" title="Chưa tải được hồ sơ CostFlow">Thử tải lại trang. Nếu bạn vừa thực hiện thao tác, kiểm tra trạng thái hồ sơ trước khi gửi lại.</Alert>
    <div className="mt-4 flex flex-wrap gap-3"><Button onClick={retry}>Thử tải lại</Button><Link className="tf-link" href="/projects">Về danh sách dự án</Link></div></div>;
}
