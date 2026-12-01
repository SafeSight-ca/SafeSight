import { redirect } from 'next/navigation';

export default async function ProjectHome({ params }: { params: Promise<{ projectId: string }> }) {
  redirect(`/p/${(await params).projectId}/review`);
}
