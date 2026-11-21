import React, { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';

export function Button({ icon, children, className = '', variant = 'secondary', ...props }) {
  return <button type="button" className={`button button-${variant} ${className}`} {...props}>{icon && <Icon name={icon} />}{children}</button>;
}

export function IconButton({ icon, label, ...props }) {
  return <button type="button" className="icon-button" aria-label={label} title={label} {...props}><Icon name={icon} size={16} /></button>;
}

export function NumberField({ value, onChange, label, suffix = 's', step = 0.001, min = 0, max, disabled, className = '' }) {
  const id = useId();
  const [draft, setDraft] = useState(String(value ?? ''));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(String(value ?? '')); }, [value, focused]);
  return <label className={`number-field ${className}`} htmlFor={id}>
    {label && <span className="field-label">{label}</span>}
    <span className="number-control"><input id={id} type="number" step={step} min={min} max={max} value={draft} disabled={disabled}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        setDraft(event.target.value);
        if (event.target.value !== '' && Number.isFinite(Number(event.target.value))) onChange(Number(event.target.value));
      }}
      onBlur={() => { setFocused(false); setDraft(String(value ?? '')); }} />{suffix && <span aria-hidden="true">{suffix}</span>}</span>
  </label>;
}

export function VolumeControl({ value, onChange, label = 'Volume', disabled }) {
  const id = useId();
  return <div className="volume-control">
    <label htmlFor={id}><span><Icon name="volume" size={15} />{label}</span><output htmlFor={id}>{Math.round(value * 100)}%</output></label>
    <input id={id} type="range" min="0" max="2" step="0.01" value={value} onChange={(event) => onChange(Number(event.target.value))} disabled={disabled} aria-label={label} />
    <div className="range-labels"><span>Mute</span><span>Original</span><span>200%</span></div>
  </div>;
}

export function UploadButton({ kind, accept, multiple = false, onFiles, disabled, children, variant = 'secondary', compact = false }) {
  const ref = useRef(null);
  return <>
    <input ref={ref} className="visually-hidden" type="file" accept={accept} multiple={multiple} tabIndex={-1} aria-label={`Upload ${kind}`} disabled={disabled}
      onChange={(event) => { const files = Array.from(event.target.files || []); event.target.value = ''; if (files.length) onFiles(files); }} />
    <Button icon="upload" variant={variant} className={compact ? 'button-small' : ''} disabled={disabled} onClick={() => ref.current?.click()}>{children}</Button>
  </>;
}

export function EmptyState({ icon = 'film', title, children, action, compact = false }) {
  return <div className={`empty-state ${compact ? 'empty-compact' : ''}`}><div className="empty-icon"><Icon name={icon} size={24} /></div><h3>{title}</h3><p>{children}</p>{action}</div>;
}

export function PanelHeading({ eyebrow, title, children, icon }) {
  return <div className="panel-heading"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{icon && <Icon name={icon} size={19} />}{title}</h2></div>{children}</div>;
}

export function Modal({ title, description, children, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const controls = () => Array.from(ref.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') || []);
    const first = ref.current?.querySelector('[data-autofocus]') || controls()[0];
    first?.focus();
    function handleKey(event) {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const elements = controls();
        if (!elements.length) return;
        const firstControl = elements[0];
        const lastControl = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === firstControl) { event.preventDefault(); lastControl.focus(); }
        else if (!event.shiftKey && document.activeElement === lastControl) { event.preventDefault(); firstControl.focus(); }
      }
    }
    document.addEventListener('keydown', handleKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', handleKey); document.body.style.overflow = overflow; previous?.focus(); };
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="modal-title"><h2 id={titleId}>{title}</h2><IconButton icon="close" label="Close dialog" onClick={onClose} /></div>
      {description && <p className="modal-description">{description}</p>}{children}
    </section>
  </div>;
}
