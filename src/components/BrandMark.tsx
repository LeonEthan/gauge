import React from 'react';

export const BrandMark: React.FC<{ size?: number; className?: string }> = ({
  size = 24,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 128 128"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect
      x="8"
      y="8"
      width="112"
      height="112"
      rx="28"
      fill="#FAF7F2"
      stroke="#DDD6CA"
      strokeWidth="4"
    />
    <rect x="28" y="33" width="72" height="11" rx="5.5" fill="#1C1917" />
    <rect x="28" y="52" width="54" height="11" rx="5.5" fill="#44403C" />
    <rect x="28" y="73" width="9.5" height="27" rx="4.75" fill="#C84426" />
    <rect x="47" y="75" width="56" height="9.5" rx="4.75" fill="#A83F26" />
    <rect x="47" y="91" width="38" height="9.5" rx="4.75" fill="#78716C" />
  </svg>
);
