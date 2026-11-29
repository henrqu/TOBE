import React from 'react';

interface TobeLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export const TobeLogo: React.FC<TobeLogoProps> = ({ size = 32, showWordmark = true, className = '' }) => {
  return (
    <div className={`inline-flex items-center gap-2.5 select-none whitespace-nowrap shrink-0 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="64" height="64" rx="16" fill="#087E8B" />
        <path
          d="M16.5 23C16.5 19.4101 19.4101 16.5 23 16.5H41C44.5899 16.5 47.5 19.4101 47.5 23V26.5C47.5 30.0899 44.5899 33 41 33H35.5V43.5C35.5 45.7091 33.7091 47.5 31.5 47.5H32.5C30.2909 47.5 28.5 45.7091 28.5 43.5V33H23C19.4101 33 16.5 30.0899 16.5 26.5V23Z"
          fill="#FFFFFF"
        />
        <circle cx="32" cy="24.75" r="3.25" fill="#42B8B0" />
        <path
          d="M21 42C21 39.2386 23.2386 37 26 37H26.75V46C26.75 46.8284 26.0784 47.5 25.25 47.5C22.9028 47.5 21 45.5972 21 43.25V42Z"
          fill="#42B8B0"
        />
        <path
          d="M43 42C43 39.2386 40.7614 37 38 37H37.25V46C37.25 46.8284 37.9216 47.5 38.75 47.5C41.0972 47.5 43 45.5972 43 43.25V42Z"
          fill="#42B8B0"
        />
      </svg>
      {showWordmark && (
        <span className="font-display text-lg font-bold tracking-tight text-[#172A2C] dark:text-[#F4F7F7]">
          TOBE
        </span>
      )}
    </div>
  );
};
