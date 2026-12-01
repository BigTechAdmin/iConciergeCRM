import { Drawer } from './Drawer';
import { CustomerPropertyLinks } from './CustomerPropertyLinks';

/** Standalone "Properties for …" screen (from the cog). Wraps the reusable
 *  property-links panel in a drawer that can pop out to full screen. */
export function CustomerProperties({ customerId, name, onClose, onBack, onChanged }: {
  customerId: string; name: string; onClose: () => void; onBack?: () => void; onChanged: () => void;
}) {
  return (
    <Drawer title={`Properties for ${name}`} width={600} onClose={onClose} onBack={onBack}>
      <CustomerPropertyLinks customerId={customerId} onChanged={onChanged} />
    </Drawer>
  );
}
