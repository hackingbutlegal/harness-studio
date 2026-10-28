import { ComponentPanel } from "@/ui/panel";

type Params = { params: Promise<{ id: string; component: string }> };

export default async function ComponentPage({ params }: Params) {
  const { id, component } = await params;
  return <ComponentPanel targetId={id} name={component} />;
}
