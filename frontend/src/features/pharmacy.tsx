import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Minus, Plus, Search, ShoppingCart, Trash2 } from 'lucide-react';
import { ResourcePage, ResourceConfig } from '@/components/ResourcePage';
import { Badge, PageHeader, StatusBadge } from '@/components/ui';
import type { Medication, MedicationBatch, StockMovement } from '@/lib/types';
import { fmtDate, fmtDateTime, money, num, opts } from '@/lib/format';
import { t, useLanguage } from '@/lib/i18n';
import { api, apiError } from '@/lib/api';
import { useList } from '@/lib/queries';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/lib/toast';
import { Tabs, medicationRel } from './common';

type CartLine = { medication: Medication; quantity: number };

function PharmacyPOS() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const medicationQuery = useList<Medication>('medications', {
    is_active: true,
    search: searchQuery,
    page_size: 100,
  });
  const medications = medicationQuery.data?.results ?? [];
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [saving, setSaving] = useState(false);
  const shown = medications;
  const total = cart.reduce(
    (sum, line) => sum + Number(line.medication.unit_price) * line.quantity,
    0,
  );

  const add = (medication: Medication) => {
    if (medication.current_stock < 1) return;
    setCart((current) => {
      const existing = current.find((line) => line.medication.id === medication.id);
      if (existing) {
        if (existing.quantity >= medication.current_stock) return current;
        return current.map((line) =>
          line.medication.id === medication.id ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      return [...current, { medication, quantity: 1 }];
    });
  };

  const changeQuantity = (id: number, amount: number) => {
    setCart((current) =>
      current
        .map((line) =>
          line.medication.id === id
            ? { ...line, quantity: Math.min(line.medication.current_stock, line.quantity + amount) }
            : line,
        )
        .filter((line) => line.quantity > 0),
    );
  };

  const checkout = async () => {
    if (!cart.length || saving) return;
    setSaving(true);
    try {
      const response = await api.post<{ payment_id: number }>('/invoices/pharmacy-sale/', {
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        payment_method: paymentMethod,
        lines: cart.map((line) => ({ medication: line.medication.id, quantity: line.quantity })),
      });
      await queryClient.invalidateQueries({ queryKey: ['medications'] });
      await queryClient.invalidateQueries({ queryKey: ['invoices'] });
      await queryClient.invalidateQueries({ queryKey: ['payments'] });
      toast.ok('Vente encaissée');
      navigate(`/print/receipt/${response.data.payment_id}`);
    } catch (error) {
      toast.err(apiError(error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
      <section className="space-y-4">
        <div className="card p-3">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" />
            <input
              autoFocus
              className="input w-full pl-9"
              placeholder="Rechercher un médicament, nom générique, dosage…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        {medicationQuery.isLoading ? (
          <div className="card p-8 text-center text-sm text-sub">Chargement du catalogue…</div>
        ) : medicationQuery.isError ? (
          <div className="card p-8 text-center text-sm text-bad">
            Impossible de charger le catalogue.
          </div>
        ) : shown.length ? (
          <div className="grid min-h-0 gap-3 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-2 xl:max-h-[clamp(12rem,calc(100dvh-26rem),42rem)] 2xl:grid-cols-3">
            {shown.map((medication) => {
              const unavailable = medication.current_stock < 1;
              return (
                <button
                  key={medication.id}
                  type="button"
                  disabled={unavailable}
                  onClick={() => add(medication)}
                  className="card flex min-h-28 flex-col justify-between p-4 text-left transition hover:border-brand/50 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>
                    <span className="block font-semibold">{medication.name}</span>
                    <span className="mt-1 block text-xs text-sub">
                      {[medication.form, medication.dosage].filter(Boolean).join(' · ') ||
                        medication.generic_name ||
                        'Médicament'}
                    </span>
                  </span>
                  <span className="mt-3 flex items-center justify-between gap-3">
                    <span className="font-bold tabular-nums">{money(medication.unit_price)}</span>
                    <Badge tone={unavailable ? 'bad' : medication.is_low_stock ? 'warn' : 'ok'}>
                      {unavailable ? 'Rupture' : `${num(medication.current_stock)} en stock`}
                    </Badge>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="card p-8 text-center text-sm text-sub">Aucun médicament trouvé.</div>
        )}
      </section>

      <aside className="card flex h-fit flex-col xl:sticky xl:top-4">
        <div className="flex items-center justify-between border-b p-4">
          <h2 className="flex items-center gap-2 font-bold">
            <ShoppingCart className="h-4 w-4" /> Panier
          </h2>
          <Badge>{cart.reduce((sum, line) => sum + line.quantity, 0)} article(s)</Badge>
        </div>
        <div className="max-h-[38vh] min-h-24 divide-y overflow-y-auto px-4">
          {cart.length ? (
            cart.map((line) => (
              <div key={line.medication.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{line.medication.name}</p>
                  <p className="text-xs text-sub">
                    {money(Number(line.medication.unit_price) * line.quantity)}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    className="btn btn-ghost btn-sm"
                    aria-label="Diminuer"
                    onClick={() => changeQuantity(line.medication.id, -1)}
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-6 text-center text-sm font-semibold tabular-nums">
                    {line.quantity}
                  </span>
                  <button
                    className="btn btn-ghost btn-sm"
                    aria-label="Augmenter"
                    disabled={line.quantity >= line.medication.current_stock}
                    onClick={() => changeQuantity(line.medication.id, 1)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    className="btn btn-ghost btn-sm text-bad"
                    aria-label="Retirer"
                    onClick={() =>
                      setCart((current) =>
                        current.filter((item) => item.medication.id !== line.medication.id),
                      )
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          ) : (
            <p className="py-8 text-center text-sm text-sub">
              Touchez un médicament pour l’ajouter.
            </p>
          )}
        </div>
        <div className="space-y-3 border-t p-4">
          <div className="grid grid-cols-2 gap-2">
            <input
              className="input"
              placeholder="Nom (facultatif)"
              value={customerName}
              onChange={(event) => setCustomerName(event.target.value)}
            />
            <input
              className="input"
              placeholder="Téléphone (facultatif)"
              value={customerPhone}
              onChange={(event) => setCustomerPhone(event.target.value)}
            />
          </div>
          <label className="block text-xs font-medium text-sub">
            Paiement
            <select
              className="input mt-1 w-full"
              value={paymentMethod}
              onChange={(event) => setPaymentMethod(event.target.value)}
            >
              <option value="CASH">Espèces</option>
              <option value="MOBILE_MONEY">Mobile Money</option>
              <option value="CARD">Carte</option>
              <option value="BANK">Banque</option>
              <option value="INSURANCE">Assurance</option>
            </select>
          </label>
          <div className="flex items-center justify-between border-t pt-3 text-lg font-extrabold">
            <span>Total</span>
            <span className="tabular-nums">{money(total)}</span>
          </div>
          <button
            className="btn btn-primary w-full justify-center py-3"
            disabled={!cart.length || saving}
            onClick={checkout}
          >
            {saving ? 'Encaissement…' : `Encaisser ${money(total)}`}
          </button>
        </div>
      </aside>
    </div>
  );
}

const medCfg: ResourceConfig<Medication> = {
  path: 'medications',
  title: 'Médicaments',
  singular: 'Médicament',
  writeRoles: ['PHARMACIST'],
  ordering: 'name',
  embedded: true,
  mobileTitle: (m) => m.name,
  filters: [
    {
      name: 'low_stock',
      label: 'Tout le stock',
      options: [{ value: 'true', label: 'Stock bas uniquement' }],
    },
  ],
  columns: [
    {
      key: 'n',
      header: 'Nom',
      render: (m) => <span className="font-semibold">{m.name}</span>,
      hideOnMobile: true,
    },
    {
      key: 'f',
      header: 'Forme / dosage',
      render: (m) => [m.form, m.dosage].filter(Boolean).join(' · ') || '—',
    },
    {
      key: 's',
      header: 'Stock',
      render: (m) => (
        <span className="tabular-nums">
          {num(m.current_stock)} {m.unit}
        </span>
      ),
    },
    {
      key: 'l',
      header: 'Alerte',
      render: (m) =>
        m.is_low_stock ? <Badge tone="warn">{t('Stock bas')}</Badge> : <Badge tone="ok">OK</Badge>,
    },
    { key: 'p', header: 'Prix', render: (m) => money(m.unit_price) },
  ],
  fields: [
    { name: 'name', label: 'Nom', type: 'text', required: true, formStep: 'Identification' },
    { name: 'generic_name', label: 'Nom générique', type: 'text', formStep: 'Identification' },
    {
      name: 'form',
      label: 'Forme',
      type: 'text',
      placeholder: 'Comprimé, sirop…',
      formStep: 'Identification',
    },
    {
      name: 'dosage',
      label: 'Dosage',
      type: 'text',
      placeholder: '500 mg',
      formStep: 'Identification',
    },
    { name: 'manufacturer', label: 'Fabricant', type: 'text', formStep: 'Détails du produit' },
    {
      name: 'unit',
      label: 'Unité',
      type: 'text',
      placeholder: 'boîte',
      formStep: 'Détails du produit',
    },
    {
      name: 'minimum_stock',
      label: 'Seuil de stock bas',
      type: 'number',
      formStep: 'Stock et prix',
    },
    {
      name: 'unit_price',
      label: 'Prix unitaire',
      type: 'number',
      step: '0.01',
      formStep: 'Stock et prix',
    },
    { name: 'is_active', label: 'Actif', type: 'checkbox', formStep: 'Stock et prix' },
  ],
  defaults: { is_active: true, minimum_stock: 0 },
};

const batchCfg: ResourceConfig<MedicationBatch> = {
  path: 'medication-batches',
  title: 'Stock par lot',
  singular: 'lot de stock',
  createLabel: 'Ajouter du stock',
  writeRoles: ['PHARMACIST'],
  ordering: 'expiration_date',
  embedded: true,
  mobileTitle: (b) => b.medication_name,
  columns: [
    {
      key: 'm',
      header: 'Médicament',
      render: (b) => <span className="font-semibold">{b.medication_name}</span>,
      hideOnMobile: true,
    },
    {
      key: 'b',
      header: 'N° de lot',
      render: (b) => <span className="font-mono text-xs">{b.batch_number}</span>,
    },
    {
      key: 'e',
      header: 'Péremption',
      render: (b) => {
        const exp = !!b.expiration_date && new Date(b.expiration_date) < new Date();
        return (
          <span className={exp ? 'font-semibold text-bad' : ''}>
            {b.expiration_date ? fmtDate(b.expiration_date) : '—'}
            {exp && ' · périmé'}
          </span>
        );
      },
    },
    { key: 'q', header: 'Quantité', render: (b) => num(b.quantity) },
    { key: 'pp', header: "Prix d'achat", render: (b) => money(b.purchase_price) },
  ],
  fields: [
    {
      name: 'medication',
      label: 'Médicament',
      type: 'relation',
      required: true,
      relation: medicationRel,
      full: true,
    },
    {
      name: 'batch_number',
      label: 'N° de lot',
      type: 'text',
      hint: 'Laissez vide pour générer le numéro automatiquement.',
    },
    { name: 'expiration_date', label: 'Date de péremption', type: 'date', required: true },
    {
      name: 'quantity',
      label: 'Quantité du lot',
      type: 'number',
      required: true,
      hint: 'Une entrée de stock est créée automatiquement pour cette quantité.',
    },
    { name: 'purchase_price', label: "Prix d'achat", type: 'number', step: '0.01' },
  ],
};

const moveCfg: ResourceConfig<StockMovement> = {
  path: 'stock-movements',
  title: 'Mouvements de stock',
  singular: 'Mouvement',
  writeRoles: ['PHARMACIST'],
  ordering: '-movement_date',
  embedded: true,
  mobileTitle: (m) => `${m.medication_name} · ${m.movement_type}`,
  filters: [
    {
      name: 'movement_type',
      label: 'Tous les types',
      options: opts(['IN', 'OUT', 'ADJUSTMENT', 'RETURN', 'EXPIRED', 'DAMAGED']),
    },
  ],
  columns: [
    { key: 'd', header: 'Date', render: (m) => fmtDateTime(m.movement_date) },
    {
      key: 'm',
      header: 'Médicament',
      render: (m) => <span className="font-semibold">{m.medication_name}</span>,
      hideOnMobile: true,
    },
    { key: 't', header: 'Type', render: (m) => <StatusBadge value={m.movement_type} /> },
    { key: 'q', header: 'Quantité', render: (m) => num(m.quantity) },
    { key: 'r', header: 'Motif', render: (m) => m.reason || m.reference || '—' },
  ],
  fields: [
    {
      name: 'medication',
      label: 'Médicament',
      type: 'relation',
      required: true,
      relation: medicationRel,
      full: true,
    },
    {
      name: 'batch',
      label: 'Lot',
      type: 'relation',
      required: true,
      relation: {
        path: 'medication-batches',
        label: (b) => `${b.batch_number} · ${b.medication_name}`,
      },
    },
    {
      name: 'movement_type',
      label: 'Type',
      type: 'select',
      required: true,
      options: opts(['IN', 'OUT', 'ADJUSTMENT', 'RETURN', 'EXPIRED', 'DAMAGED']),
    },
    { name: 'quantity', label: 'Quantité', type: 'number', required: true },
    { name: 'reason', label: 'Motif', type: 'text' },
    { name: 'reference', label: 'Référence', type: 'text' },
  ],
  defaults: { movement_type: 'IN' },
};

export function PharmacyPage() {
  useLanguage();
  const [createActions, setCreateActions] = useState<{
    med: (() => void) | null;
    batch: (() => void) | null;
    move: (() => void) | null;
  }>({ med: null, batch: null, move: null });
  const registerMed = useCallback(
    (open: (() => void) | null) => setCreateActions((actions) => ({ ...actions, med: open })),
    [],
  );
  const registerBatch = useCallback(
    (open: (() => void) | null) => setCreateActions((actions) => ({ ...actions, batch: open })),
    [],
  );
  const registerMove = useCallback(
    (open: (() => void) | null) => setCreateActions((actions) => ({ ...actions, move: open })),
    [],
  );
  return (
    <>
      <PageHeader title="Pharmacie" subtitle="Caisse, médicaments, lots et mouvements de stock" />
      <Tabs
        actions={(activeTabId) => {
          const action = {
            med: { label: 'Nouveau médicament', onClick: createActions.med },
            batch: { label: 'Ajouter du stock', onClick: createActions.batch },
            move: { label: 'Nouveau mouvement', onClick: createActions.move },
          }[activeTabId];
          return action?.onClick ? (
            <button className="btn btn-primary" onClick={action.onClick}>
              <Plus className="h-4 w-4" />
              {t(action.label)}
            </button>
          ) : null;
        }}
        tabs={[
          {
            id: 'sale',
            label: 'Caisse',
            node: <PharmacyPOS />,
          },
          {
            id: 'med',
            label: 'Médicaments',
            node: (
              <ResourcePage
                cfg={{ ...medCfg, hideCreateButton: true }}
                onCreateActionReady={registerMed}
              />
            ),
          },
          {
            id: 'batch',
            label: 'Stock',
            node: (
              <ResourcePage
                cfg={{ ...batchCfg, hideCreateButton: true }}
                onCreateActionReady={registerBatch}
              />
            ),
          },
          {
            id: 'move',
            label: 'Mouvements',
            node: (
              <ResourcePage
                cfg={{ ...moveCfg, hideCreateButton: true }}
                onCreateActionReady={registerMove}
              />
            ),
          },
        ]}
      />
    </>
  );
}
