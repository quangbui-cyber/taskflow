import { notFound } from "next/navigation";
import DayTimePickerShowcase from "./DayTimePickerShowcase";

export default function DayTimePickerDevPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }
  return <DayTimePickerShowcase />;
}
