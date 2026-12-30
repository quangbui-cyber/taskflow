import Link from "next/link";
export default function ProjectNotFound() {
  return <div className="tf-module-page"><h1 className="tf-module-title">Không mở được hồ sơ</h1><p className="tf-ui-help">Hồ sơ không tồn tại hoặc tài khoản của bạn chưa được cấp quyền xem. Kiểm tra đường dẫn hoặc liên hệ người phụ trách dự án.</p><Link className="tf-link" href="/projects">Về danh sách dự án</Link></div>;
}
