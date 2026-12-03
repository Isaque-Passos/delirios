"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatCentsBRL } from "@/lib/format";
import { addToProvisionalCart } from "@/lib/cart/client-cart";

interface VariantOption {
  id: string;
  sku: string;
  label: string;
  size: string | null;
  color: string | null;
  priceCents: number;
  stockAvailable: number;
}

interface Props {
  productName: string;
  isConcept: boolean;
  isActive: boolean;
  variants: VariantOption[];
}

export function ProductDetailClient({ productName, isConcept, isActive, variants }: Props) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string>(
    () => variants.find((v) => v.stockAvailable > 0)?.id ?? variants[0]?.id ?? ""
  );
  const [quantity, setQuantity] = useState(1);
  const [addedMsg, setAddedMsg] = useState<string | null>(null);

  const selected = variants.find((v) => v.id === selectedId) ?? null;

  if (isConcept || !isActive || variants.length === 0) {
    return (
      <div className="alert" style={{ background: "#e9e2d6" }}>
        {isConcept
          ? "Este item é apenas uma proposta conceitual em desenvolvimento. Preço, materiais, variantes e abertura de venda ainda serão confirmados."
          : "Este produto está temporariamente indisponível para venda."}
      </div>
    );
  }

  function handleAdd() {
    if (!selected || selected.stockAvailable < quantity) return;
    addToProvisionalCart(selected.id, quantity);
    setAddedMsg(`"${productName} (${selected.label})" adicionado ao carrinho.`);
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      <div className="field">
        <label htmlFor="variant-select">Escolha a variante (tamanho / cor)</label>
        <select
          id="variant-select"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value);
            setQuantity(1);
            setAddedMsg(null);
          }}
        >
          {variants.map((v) => (
            <option key={v.id} value={v.id} disabled={v.stockAvailable <= 0}>
              {v.label} — {formatCentsBRL(v.priceCents)} ({v.stockAvailable > 0 ? `${v.stockAvailable} disponível` : "Esgotado"})
            </option>
          ))}
        </select>
      </div>

      {selected && (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
            <div>
              <span style={{ fontSize: "12px", color: "var(--ink-muted)", display: "block" }}>
                Código: {selected.sku} · Disponível em estoque: {selected.stockAvailable}
              </span>
              <strong className="tabular" style={{ fontSize: "28px", color: "var(--wine)" }}>
                {formatCentsBRL(selected.priceCents * quantity)}
              </strong>
            </div>

            <div className="field" style={{ width: "110px" }}>
              <label htmlFor="prod-qty">Quantidade</label>
              <input
                id="prod-qty"
                type="number"
                min={1}
                max={Math.max(1, Math.min(10, selected.stockAvailable))}
                value={quantity}
                onChange={(e) =>
                  setQuantity(
                    Math.max(1, Math.min(10, selected.stockAvailable || 1, Number(e.target.value) || 1))
                  )
                }
              />
            </div>
          </div>

          {addedMsg && (
            <div role="status" className="alert alert-ok">
              {addedMsg}
            </div>
          )}

          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-wine"
              disabled={selected.stockAvailable <= 0}
              onClick={handleAdd}
            >
              {selected.stockAvailable <= 0 ? "Variante esgotada" : "Adicionar ao carrinho"}
            </button>
            <button
              type="button"
              className="btn btn-outline-dark"
              onClick={() => {
                if (selected.stockAvailable >= quantity) {
                  addToProvisionalCart(selected.id, quantity);
                  router.push("/carrinho");
                }
              }}
              disabled={selected.stockAvailable <= 0}
            >
              Comprar agora ↗
            </button>
          </div>
        </>
      )}
    </div>
  );
}
