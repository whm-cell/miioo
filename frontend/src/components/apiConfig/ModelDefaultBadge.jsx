const BADGE_STYLES = {
  platform: 'bg-blue-alpha-20 text-brand-main',
  user: 'bg-green-alpha-20 text-text-success',
  invalid: 'bg-red-alpha-20 text-text-danger',
  context: 'border border-orange-alpha-20 bg-orange-alpha-10 text-text-alert',
};

export default function ModelDefaultBadge({ kind, children }) {
  return (
    <span className={`inline-flex items-center rounded-[4px] px-[6px] py-[2px] text-font-size-12 leading-[16px] ${BADGE_STYLES[kind]}`}>
      {children}
    </span>
  );
}
