import { Drawer } from './Drawer';
import { PropertyForm, type FromParcel } from './PropertyForm';

/** Drawer for creating a new property (edit of existing properties happens in the
 *  tabbed drawer). Uses the shared Drawer so it has the full-screen pop-out. */
export function EditProperty({ propertyId, onClose, onSaved, fromParcels }: {
  propertyId: string | null; onClose: () => void; onSaved: (msg: string) => void;
  /** Build 38: the land parcels a new property is made from. */
  fromParcels?: FromParcel[];
}) {
  return (
    <Drawer title={propertyId ? 'Edit Property' : 'New Property'} width={620} onClose={onClose}>
      <PropertyForm propertyId={propertyId} onSaved={onSaved} fromParcels={fromParcels} />
    </Drawer>
  );
}
