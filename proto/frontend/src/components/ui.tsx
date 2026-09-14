import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

export function Button({ className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={`rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50 ${className}`}
      {...p}
    />
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-neutral-200 bg-white p-4 shadow-sm">{children}</div>;
}

export function Input({ className = '', ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-md border border-neutral-300 px-3 py-2 text-sm ${className}`}
      {...p}
    />
  );
}
