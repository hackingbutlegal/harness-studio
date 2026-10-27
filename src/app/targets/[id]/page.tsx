import { Dashboard } from "@/ui/dashboard";

export default async function TargetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Dashboard targetId={id} />;
}
