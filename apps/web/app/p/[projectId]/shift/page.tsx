import { redirect } from 'next/navigation';

/** The shift summary is part of Today now; old links still work. */
export default async function Shift({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ hours?: string }> }) {
  const { projectId } = await params;
  const { hours } = await searchParams;
  redirect(`/p/${projectId}/today${hours ? `?hours=${encodeURIComponent(hours)}` : ''}`);
}
