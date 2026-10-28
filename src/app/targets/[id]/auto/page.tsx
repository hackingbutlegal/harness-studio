import { AutoBuildPage } from "@/ui/auto-build";

export default async function TargetAutoBuildPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AutoBuildPage targetId={id} />;
}
