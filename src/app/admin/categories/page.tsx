import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { CategoryForm } from '@/components/admin/CategoryForm';
import { FolderTree, Plus } from 'lucide-react';

export default async function AdminCategoriesPage() {
  const supabase = await createClient();
  const { data: dbCategories } = await supabase
    .from('categories')
    .select('*')
    .order('sort_order', { ascending: true });
  const categories = dbCategories || [];
  const { data: dbCourses } = await supabase
    .from('courses')
    .select('id, category_id');
  const courses = dbCourses || [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
          Course Categories & Domains
        </h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Organize engineering masterclasses into specialized technical disciplines.
        </p>
      </div>

      {/* Add Category Card */}
      <Card className="border border-slate-200 bg-white">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold text-jpdark flex items-center gap-2">
            <Plus className="h-4 w-4 text-jpblue" />
            <span>Create New Engineering Category</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <CategoryForm />
        </CardContent>
      </Card>

      {/* Categories Table */}
      {categories.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">No categories yet</p>
          <p className="text-xs text-jpmuted mt-1">Create the first category above.</p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Category Name</th>
                <th className="p-4">Slug</th>
                <th className="p-4">Description</th>
                <th className="p-4 text-right pr-5">Courses</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {categories.map((cat) => {
                const count = courses.filter((c) => c.category_id === cat.id).length;
                return (
                  <tr key={cat.id} className="hover:bg-slate-50/70 transition-colors">
                    <td data-label="Category Name" className="p-4 pl-5 font-bold text-jpdark flex items-center gap-2">
                      <FolderTree className="h-4 w-4 text-jpblue" />
                      <span>{cat.name}</span>
                    </td>
                    <td data-label="Slug" className="p-4 font-mono text-jpmuted">/{cat.slug}</td>
                    <td data-label="Description" className="p-4 text-jpmuted max-w-md">{cat.description || '—'}</td>
                    <td data-label="Courses" className="p-4 text-right pr-5 font-bold text-jpdark">
                      {count} {count === 1 ? 'course' : 'courses'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
