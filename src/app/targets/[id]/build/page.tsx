import { BuildPage } from "@/ui/build";

export default async function TargetBuildPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BuildPage targetId={id} />;
}
