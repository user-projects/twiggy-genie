import { GroupOrder } from "@/components/GroupOrder";

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  return <GroupOrder code={(await params).code} />;
}
