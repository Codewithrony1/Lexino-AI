import { notFound } from 'next/navigation';
import { categories } from '../categories';
import Form from '../Form';

export default async function Category({params}:{params:Promise<{category:string}>}) {
  const {category} = await params;
  if (!categories.some(([key])=>key===category)) notFound();
  return <Form category={category} />;
}
