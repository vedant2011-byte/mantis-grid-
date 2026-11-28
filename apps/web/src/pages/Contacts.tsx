import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber, relativeTime } from '@/lib/utils';
import { Badge, Button, Card, EmptyState, ErrorState, Input, Label, Modal, PageHeader, Select, Skeleton, useToast } from '@/components/ui';

type Contact = {
  id: string;
  name: string | null;
  role: string | null;
  email: string | null;
  emailStatus: string;
  phone: string | null;
  source: string;
  sourceUrl: string | null;
  confidence: number;
  lastVerifiedAt: string | null;
  editable: boolean;
  business: { id: string; name: string; city: string | null };
};

type LeadOption = { id: string; businessId: string; name: string };

const EMPTY_FORM = { businessId: '', name: '', role: '', email: '', phone: '' };

export default function ContactsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const contacts = useQuery({
    queryKey: ['contacts', q],
    queryFn: () => api<{ total: number; contacts: Contact[] }>(`/contacts?pageSize=100${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });

  const leads = useQuery({
    queryKey: ['leads-for-contacts'],
    queryFn: () => api<{ leads: LeadOption[] }>('/leads?pageSize=100'),
    enabled: formOpen,
  });

  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        businessId: form.businessId,
        name: form.name.trim() || undefined,
        role: form.role.trim() || undefined,
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
      };
      if (editing) {
        const { businessId: _businessId, ...patch } = payload;
        return api(`/contacts/${editing.id}`, { method: 'PATCH', body: patch });
      }
      return api('/contacts', { method: 'POST', body: payload });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['contacts'] });
      toast.push({ tone: 'success', title: editing ? 'Contact updated' : 'Contact added' });
      closeForm();
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not save the contact', description: error.message }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/contacts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['contacts'] });
      toast.push({ tone: 'success', title: 'Contact removed' });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not remove the contact', description: error.message }),
  });

  const rows = contacts.data?.contacts ?? [];
  const canSave = editing ? Boolean(form.name.trim() || form.email.trim() || form.phone.trim()) : Boolean(form.businessId && (form.name.trim() || form.email.trim() || form.phone.trim()));

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const openEdit = (contact: Contact) => {
    setEditing(contact);
    setForm({
      businessId: contact.business.id,
      name: contact.name ?? '',
      role: contact.role ?? '',
      email: contact.email ?? '',
      phone: contact.phone ?? '',
    });
    setFormOpen(true);
  };

  return (
    <div>
      <PageHeader
        title="Contacts"
        description="People attached to saved leads. Addresses are marked with their real verification state — nothing is labelled verified unless a verification service confirmed it."
        actions={
          <>
            <Badge tone="neutral">{formatNumber(contacts.data?.total ?? 0)} contacts</Badge>
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" /> Add contact
            </Button>
          </>
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-400" />
            <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Name, email or phone" className="h-8 w-[260px] py-0 pl-8 text-[12.5px]" />
          </div>
          <span className="ml-auto text-[11.5px] text-ink-400">Contacts come from enrichment, import, or a manual entry you add here.</span>
        </div>

        {contacts.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-11" />)}</div>
        ) : contacts.error ? (
          <div className="p-4"><ErrorState message={(contacts.error as Error).message} onRetry={() => contacts.refetch()} /></div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Users className="h-4 w-4" />}
            title={q ? 'No contacts match that search' : 'No contacts yet'}
            description={
              q
                ? 'Clear the search to see every contact in this workspace.'
                : 'Open a lead and run enrichment, or add a named person you already know about the business. Details you type are marked syntax-checked, never verified.'
            }
            action={<Button size="sm" onClick={openCreate}><Plus className="h-4 w-4" /> Add contact</Button>}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Business</th>
                  <th>Email</th>
                  <th className="w-24">Status</th>
                  <th className="w-32">Phone</th>
                  <th className="w-24">Confidence</th>
                  <th className="w-28">Verified</th>
                  <th className="w-16" />
                </tr>
              </thead>
              <tbody>
                {rows.map((contact) => (
                  <tr key={contact.id}>
                    <td>
                      <span className="block text-[13px] font-medium text-ink-900">{contact.name ?? 'Unnamed contact'}</span>
                      <span className="block text-[11.5px] text-ink-500">{contact.role ?? (contact.source === 'MANUAL' ? 'Added manually' : 'Role unknown')}</span>
                    </td>
                    <td>
                      <Link to="/leads" className="text-[12.5px] text-ink-700 hover:text-accent-700">{contact.business.name}</Link>
                      <span className="block text-[11px] text-ink-400">{contact.business.city ?? '—'}</span>
                    </td>
                    <td className="max-w-[220px] truncate text-[12.5px] text-ink-700">{contact.email ?? '—'}</td>
                    <td><Badge tone={contact.emailStatus === 'VERIFIED' ? 'success' : contact.emailStatus === 'SYNTAX_VALID' ? 'info' : 'neutral'}>{contact.emailStatus.toLowerCase().replace(/_/g, ' ')}</Badge></td>
                    <td className="text-[12px] text-ink-600">{contact.phone ?? '—'}</td>
                    <td className="text-[12px] text-ink-600">{Math.round(contact.confidence * 100)}%</td>
                    <td className="text-[11.5px] text-ink-500">{contact.lastVerifiedAt ? relativeTime(contact.lastVerifiedAt) : '—'}</td>
                    <td>
                      {contact.editable ? (
                        <div className="flex items-center justify-end gap-1">
                          <button className="rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label={`Edit ${contact.name ?? 'contact'}`} onClick={() => openEdit(contact)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            className="rounded p-1 text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                            aria-label={`Delete ${contact.name ?? 'contact'}`}
                            onClick={() => {
                              if (window.confirm(`Remove ${contact.name ?? 'this contact'} from ${contact.business.name}?`)) remove.mutate(contact.id);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span className="block text-right text-[11px] text-ink-300" title="Source data from a discovery provider is read-only">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={formOpen}
        onClose={closeForm}
        title={editing ? 'Edit contact' : 'Add a contact'}
        description="Only add details you are entitled to use. Typed addresses are syntax-checked and labelled accordingly."
        footer={
          <>
            <Button variant="secondary" onClick={closeForm}>Cancel</Button>
            <Button loading={save.isPending} disabled={!canSave} onClick={() => save.mutate()}>{editing ? 'Save changes' : 'Add contact'}</Button>
          </>
        }
      >
        <div className="space-y-3">
          {editing ? (
            <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-[12.5px] text-ink-600">
              {editing.business.name}
            </div>
          ) : (
            <div>
              <Label>Lead</Label>
              <Select value={form.businessId} onChange={(event) => setForm({ ...form, businessId: event.target.value })}>
                <option value="">{leads.isLoading ? 'Loading leads…' : 'Choose a saved lead'}</option>
                {(leads.data?.leads ?? []).map((lead) => (
                  <option key={lead.id} value={lead.businessId}>{lead.name}</option>
                ))}
              </Select>
              {!leads.isLoading && (leads.data?.leads ?? []).length === 0 ? (
                <p className="mt-1.5 text-[11.5px] text-amber-700">Save a lead first — contacts are attached to a business you are working.</p>
              ) : null}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>Name</Label><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ravi Shah" /></div>
            <div><Label>Role</Label><Input value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} placeholder="Practice manager" /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="ravi@example.com" /></div>
            <div><Label>Phone</Label><Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+91 98200 00000" /></div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
