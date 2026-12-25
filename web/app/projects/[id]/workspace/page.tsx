'use client';

import { use } from 'react';
import ProjectWorkspace from '@/components/ProjectWorkspace';

export default function ProjectWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  return <ProjectWorkspace projectId={use(params).id} />;
}
