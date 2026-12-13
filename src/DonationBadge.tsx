import type {Message} from './types';

export function DonationBadge({donation,tier,combo}:Pick<Message,'donation'>&{tier?:number;combo?:number}){
  if(!donation)return null;
  const resolvedTier=tier||(donation.amount>=70?3:donation.amount>=30?2:1);
  return <span className={`donation-amount tier-${resolvedTier}`}>
    후원 {donation.amount}P{donation.anonymous?' · 익명':''}
    {combo&&combo>=2?<em className="donation-combo-chip">×{combo}</em>:null}
  </span>;
}
