"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { TIMEZONE_SAO_PAULO } from "@/lib/format";
import styles from "./DateTimePicker.module.css";

const WEEKDAYS = ["D", "S", "T", "Q", "Q", "S", "S"];
const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => pad(i * 5));
const DEFAULT_TIME = "22:00";
const POPOVER_WIDTH = 292;
const ARROW_DAYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function pad(n: number) {
  return String(n).padStart(2, "0");
}

// Datas de calendário são manipuladas em UTC para não depender do fuso do navegador.
function toKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function fromKey(key: string) {
  return new Date(`${key}T00:00:00Z`);
}

function addDays(key: string, days: number) {
  const date = fromKey(key);
  date.setUTCDate(date.getUTCDate() + days);
  return toKey(date);
}

function addMonths(month: string, count: number) {
  const date = fromKey(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return toKey(date).slice(0, 7);
}

function todayKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE_SAO_PAULO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatKey(key: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", ...options }).format(fromKey(key));
}

function monthDays(month: string) {
  const first = fromKey(`${month}-01`);
  const total = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return {
    offset: first.getUTCDay(),
    days: Array.from({ length: total }, (_, i) => `${month}-${pad(i + 1)}`),
  };
}

interface DateTimePickerProps {
  id: string;
  /** Data e hora local no formato "AAAA-MM-DDTHH:mm", ou vazio. */
  value: string;
  onChange: (value: string) => void;
}

export function DateTimePicker({ id, value, onChange }: DateTimePickerProps) {
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const [month, setMonth] = useState("");
  const [time, setTime] = useState(DEFAULT_TIME);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const focusDayRef = useRef<string | null>(null);

  const selectedDay = value.slice(0, 10);
  const [hour, minute] = time.split(":");

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.scrollIntoView({ block: "nearest" });
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || !focusDayRef.current) return;
    popoverRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDayRef.current}"]`)?.focus();
    focusDayRef.current = null;
  }, [open, month]);

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    setAlignRight(left + POPOVER_WIDTH > document.documentElement.clientWidth - 8);
    setMonth((selectedDay || todayKey()).slice(0, 7));
    setTime(value.slice(11, 16) || DEFAULT_TIME);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function changeTime(next: string) {
    setTime(next);
    if (selectedDay) onChange(`${selectedDay}T${next}`);
  }

  function moveFocus(e: React.KeyboardEvent, day: string) {
    const step = ARROW_DAYS[e.key];
    if (!step) return;
    e.preventDefault();
    const target = addDays(day, step);
    if (target.slice(0, 7) === month) {
      popoverRef.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`)?.focus();
    } else {
      focusDayRef.current = target;
      setMonth(target.slice(0, 7));
    }
  }

  function renderCalendar() {
    const { offset, days } = monthDays(month);
    const today = todayKey();
    const minutes = MINUTES.includes(minute) ? MINUTES : [...MINUTES, minute].sort();
    return (
      <div
        ref={popoverRef}
        role="dialog"
        aria-label="Escolher data e hora"
        className={`${styles.popover} ${alignRight ? styles.alignRight : ""}`}
      >
        <div className={styles.header}>
          <button type="button" className={styles.nav} aria-label="Mês anterior" onClick={() => setMonth(addMonths(month, -1))}>
            <ChevronLeft size={18} aria-hidden />
          </button>
          <strong className={styles.month} aria-live="polite">
            {formatKey(`${month}-01`, { month: "long", year: "numeric" })}
          </strong>
          <button type="button" className={styles.nav} aria-label="Próximo mês" onClick={() => setMonth(addMonths(month, 1))}>
            <ChevronRight size={18} aria-hidden />
          </button>
        </div>

        <div className={styles.grid}>
          {WEEKDAYS.map((label, i) => (
            <span key={i} className={styles.weekday} aria-hidden>
              {label}
            </span>
          ))}
          {days.map((day, i) => (
            <button
              key={day}
              type="button"
              data-day={day}
              className={styles.day}
              style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
              aria-label={formatKey(day, { dateStyle: "full" })}
              aria-pressed={day === selectedDay}
              aria-current={day === today ? "date" : undefined}
              onClick={() => onChange(`${day}T${time}`)}
              onKeyDown={(e) => moveFocus(e, day)}
            >
              {i + 1}
            </button>
          ))}
        </div>

        <div className={styles.time}>
          <span>Hora</span>
          <select aria-label="Hora" value={hour} onChange={(e) => changeTime(`${e.target.value}:${minute}`)}>
            {HOURS.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
          <span aria-hidden>:</span>
          <select aria-label="Minuto" value={minute} onChange={(e) => changeTime(`${hour}:${e.target.value}`)}>
            {minutes.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={styles.clear}
            disabled={!value}
            onClick={() => {
              onChange("");
              close();
            }}
          >
            Limpar
          </button>
          <button type="button" className={styles.done} onClick={close}>
            Pronto
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={styles.root}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={styles.trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={`${id}-value`}
        onClick={toggle}
      >
        <span id={`${id}-value`} className={value ? undefined : styles.placeholder}>
          {value
            ? `${formatKey(selectedDay, { day: "2-digit", month: "2-digit", year: "numeric" })} ${value.slice(11, 16)}`
            : "Escolher data"}
        </span>
        <CalendarDays size={18} className={styles.icon} aria-hidden />
      </button>
      {open && renderCalendar()}
    </div>
  );
}
