"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { COSTFLOW_TERMS } from "@/lib/costflow/terminology";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Alert, Badge, EmptyState, Panel } from "@/components/ui/Presentation";
import { ModuleTabs, MetricCard } from "@/components/ui/ModuleUI";
import { Collapsible } from "@/components/ui/Collapsible";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Drawer } from "@/components/ui/Drawer";
import { FilterBar } from "@/components/ui/FilterBar";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { TermHint } from "@/components/ui/TermHint";

export default function CostFlowFoundationExamples() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [group, setGroup] = useState("all");
  const [selected, setSelected] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [demoError, setDemoError] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const requestClose = () => note ? setConfirmOpen(true) : setDrawerOpen(false);

  return <section id="costflow-foundation" aria-labelledby="costflow-foundation-title" className="space-y-4">
    <Panel>
      <SectionHeader id="costflow-foundation-title" title="Nền tương tác CostFlow" description="Chỉ là ví dụ giao diện; không ghi hồ sơ, ký hoặc chuyển tiền."
        actions={<Button variant="secondary" disabled>Thao tác chưa đủ điều kiện (mẫu)</Button>} />
      <div className="mt-5 space-y-5">
        <FilterBar label="Bộ lọc hồ sơ mẫu" hasFilters={!!query || status !== "all"} onReset={() => { setQuery(""); setStatus("all"); }}>
          <Input label="Tìm hồ sơ mẫu" value={query} onChange={event => setQuery(event.target.value)} />
          <Select label="Trạng thái hồ sơ mẫu" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="all">Tất cả</option><option value="open">Chờ xử lý</option>
          </Select>
        </FilterBar>
        <ModuleTabs label="Nhóm hồ sơ mẫu" variant="compact" active={group} onChange={setGroup} tabs={[
          { id: "all", label: "Tất cả hồ sơ", count: 2 }, { id: "mine", label: "Chờ tôi xử lý", count: 1 },
          { id: "disabled", label: "Nhóm chưa được phép xử lý có tên rất dài để kiểm tra xuống dòng trên điện thoại", disabled: true },
        ]} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MetricCard label="Chờ xử lý mẫu" value="2" hint="Bấm để đổi trạng thái chọn trong ví dụ." icon={FileText} selected={selected} onClick={() => setSelected(value => !value)} />
          <MetricCard label="Chưa có quyền thao tác (mẫu)" value="—" hint="Ví dụ disabled; không suy ra quyền thực tế." icon={FileText} disabled onClick={() => undefined} />
        </div>
        <p className="text-sm">IC <TermHint label="IC" explanation={COSTFLOW_TERMS.IC.explanation} /> · AC <TermHint label="AC" explanation={COSTFLOW_TERMS.AC.explanation} />
          <TermHint label="Thuật ngữ chưa khả dụng" explanation="Ví dụ disabled." disabled /></p>
        <p className="tf-ui-help">Thông tin bắt buộc và lỗi luôn hiển thị trực tiếp, không chỉ nằm trong phần giải thích.</p>
        <Collapsible title="Chứng từ mẫu" summary={<Badge tone="warning">0 tài liệu</Badge>}
          blocking={<Alert tone="warning" title="Còn thiếu chứng từ mẫu">Thông báo vẫn thấy khi mục chứng từ đóng.</Alert>}>
          <EmptyState title="Chưa có chứng từ mẫu" description="Bổ sung chứng từ phù hợp trước khi gửi hồ sơ."
            action={<Button variant="secondary" disabled>Chọn chứng từ mẫu</Button>} />
        </Collapsible>
        <Collapsible title="Lịch sử mẫu" open={historyOpen} onOpenChange={setHistoryOpen} summary={<Badge>1 sự kiện</Badge>}>
          <p>Ví dụ lịch sử được giữ khi giao diện cập nhật.</p>
        </Collapsible>
        <Collapsible title="Mục chưa đủ điều kiện (mẫu)" disabled><p>Nội dung chưa khả dụng.</p></Collapsible>
        <Button variant="secondary" onClick={() => setRefreshes(value => value + 1)}>Cập nhật mẫu không đóng mục</Button>
        <output className="ml-3" aria-label="Số lần cập nhật mẫu">{refreshes}</output>
        <SectionHeader level={3} title="Tiêu đề vùng có nội dung dài để kiểm tra việc xuống dòng và giữ nút thao tác trong vùng trên màn hình nhỏ"
          actions={<Button onClick={() => { setConfirmed(false); setDrawerOpen(true); }}>Mở chi tiết mẫu</Button>} />
        {confirmed && <p role="status">Đã xác nhận thao tác mẫu.</p>}
      </div>
    </Panel>
    <Drawer open={drawerOpen} onClose={requestClose} title="Chi tiết mẫu" description="Giữ focus trong vùng chi tiết; nội dung bên ngoài không cuộn."
      footer={<Button variant="secondary" onClick={requestClose}>Đóng chi tiết mẫu</Button>}>
      <div className="space-y-4">
        <Input label="Ghi chú mẫu" value={note} onChange={event => setNote(event.target.value)} />
        <p>IC <TermHint label="IC trong chi tiết" explanation={COSTFLOW_TERMS.IC.explanation} /></p>
        <Button variant="danger" onClick={() => setConfirmOpen(true)}>Mở xác nhận mẫu</Button>
        <Alert tone="danger" title="Ví dụ lỗi cần hiển thị trực tiếp">Phần hướng dẫn này không bị giấu trong chú giải hoặc mục thu gọn.</Alert>
        {Array.from({ length: 8 }, (_, index) => <p key={index}>Nội dung chi tiết mẫu {index + 1}: chứng từ và phiên bản sẽ được màn nghiệp vụ cung cấp.</p>)}
      </div>
      <ConfirmDialog open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Xác nhận bỏ thay đổi mẫu" danger confirmLabel="Bỏ thay đổi mẫu"
        consequences={["Ghi chú mẫu chưa lưu sẽ được bỏ.", "Ví dụ này không thay đổi hồ sơ nghiệp vụ hoặc giao dịch tiền."]}
        pending={pending} error={demoError ? "Ví dụ lỗi: cần kiểm tra lại chứng từ." : undefined}
        onConfirm={() => { if (demoError) return; setNote(""); setConfirmOpen(false); setDrawerOpen(false); setConfirmed(true); }}>
        <div className="tf-ui-actions mt-4">
          <Button variant="secondary" onClick={() => setPending(value => !value)}>Đổi trạng thái đang xử lý mẫu</Button>
          <Button variant="secondary" onClick={() => setDemoError(value => !value)}>Đổi trạng thái lỗi mẫu</Button>
        </div>
      </ConfirmDialog>
    </Drawer>
  </section>;
}
