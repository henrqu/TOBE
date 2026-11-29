import React, { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { resolvePrivateStorageUrl } from '../../services/supabaseData';

export function usePrivateMediaSrc(src: string | null | undefined): string | null {
  const [resolved, setResolved] = useState<string | null>(null);

  useEffect(() => {
    if (!src) {
      setResolved(null);
      return;
    }
    if (
      src.startsWith('http://') ||
      src.startsWith('https://') ||
      src.startsWith('blob:') ||
      src.startsWith('data:')
    ) {
      setResolved(src);
      return;
    }
    let active = true;
    resolvePrivateStorageUrl(src)
      .then((url) => {
        if (active) setResolved(url);
      })
      .catch(() => {
        if (active) setResolved(null);
      });
    return () => {
      active = false;
    };
  }, [src]);

  return resolved;
}

interface AvatarProps {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  online?: boolean;
}

const SIZE_CLASSES = {
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 text-base',
  xl: 'w-16 h-16 text-lg',
};

export const Avatar: React.FC<AvatarProps> = ({ name, src, size = 'md', online }) => {
  const resolved = usePrivateMediaSrc(src);
  const safeName = typeof name === 'string' && name.trim() ? name.trim() : 'T';
  const initials = safeName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  return (
    <div
      className={`relative inline-flex items-center justify-center rounded-full bg-[#087E8B]/12 text-[#087E8B] dark:bg-[#42B8B0]/15 dark:text-[#42B8B0] font-semibold shrink-0 select-none ${SIZE_CLASSES[size]}`}
    >
      {resolved ? (
        <img
          src={resolved}
          alt={name}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover rounded-full"
        />
      ) : (
        <span>{initials || 'T'}</span>
      )}
      {online && (
        <span
          title="Online agora"
          className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#42B8B0] ring-2 ring-white dark:ring-[#101C1E]"
        />
      )}
    </div>
  );
};

export const PrivateImage: React.FC<{ src: string; alt: string; className?: string }> = ({
  src,
  alt,
  className = '',
}) => {
  const resolved = usePrivateMediaSrc(src);
  if (!resolved) {
    return (
      <div
        className={`flex items-center justify-center bg-[#F4F7F7] dark:bg-[#192A2C] text-[#748486] text-xs rounded-lg p-6 ${className}`}
      >
        A carregar imagem...
      </div>
    );
  }
  return <img src={resolved} alt={alt} referrerPolicy="no-referrer" className={className} />;
};

export const PrivateVideo: React.FC<{ src: string; className?: string }> = ({ src, className = '' }) => {
  const resolved = usePrivateMediaSrc(src);
  if (!resolved) {
    return (
      <div
        className={`flex items-center justify-center bg-[#F4F7F7] dark:bg-[#192A2C] text-[#748486] text-xs rounded-lg p-6 ${className}`}
      >
        A carregar vídeo...
      </div>
    );
  }
  return <video src={resolved} controls playsInline className={className} />;
};

export const PrivateAudio: React.FC<{ src: string; className?: string }> = ({ src, className = '' }) => {
  const resolved = usePrivateMediaSrc(src);
  if (!resolved) {
    return <span className="text-xs text-[#748486]">A carregar áudio...</span>;
  }
  return <audio src={resolved} controls className={className} />;
};

export const PrivateFileDownload: React.FC<{ src: string; fileName: string; fileSizeBytes: number }> = ({
  src,
  fileName,
  fileSizeBytes,
}) => {
  const handleDownload = async () => {
    try {
      const url = await resolvePrivateStorageUrl(src);
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
    } catch {
      // handled cleanly
    }
  };

  const kb = Math.max(1, Math.round(fileSizeBytes / 1024));
  const sizeLabel = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;

  return (
    <button
      type="button"
      onClick={handleDownload}
      className="flex items-center gap-3 px-3 py-2 rounded-lg border border-black/10 dark:border-white/10 bg-white/70 dark:bg-[#101C1E]/60 hover:bg-white dark:hover:bg-[#101C1E] transition-colors text-left w-full"
    >
      <FileText className="w-4 h-4 text-[#087E8B] dark:text-[#42B8B0] shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-[#172A2C] dark:text-[#F4F7F7] truncate">{fileName}</p>
        <p className="text-[11px] text-[#748486] tabular-nums">{sizeLabel}</p>
      </div>
      <Download className="w-4 h-4 text-[#748486] shrink-0" />
    </button>
  );
};
