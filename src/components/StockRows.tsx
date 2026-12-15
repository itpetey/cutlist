import { NumField } from './NumField'
import { PlusIcon, TrashIcon } from './icons'
import { newStock, type StockRow } from '../lib/job'

interface StockRowsProps {
  rows: StockRow[]
  onChange: (rows: StockRow[]) => void
}

/** The lengths a timber profile can be bought in, each with its price and quantity. */
export function StockRows({ rows, onChange }: StockRowsProps) {
  const patch = (id: string, changes: Partial<StockRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...changes } : row)))

  const remove = (id: string) => onChange(rows.filter((row) => row.id !== id))

  return (
    <div className="stock-block">
      {rows.length === 0 ? (
        <p className="empty-rows">No stock lengths yet. Add the lengths you can buy.</p>
      ) : (
        <table className="rows stock-rows">
          <colgroup>
            <col style={{ width: '39%' }} />
            <col style={{ width: '21%' }} />
            <col style={{ width: '21%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '7%' }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Length mm</th>
              <th scope="col">Price AUD</th>
              <th scope="col">Qty</th>
              <th scope="col">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((stock) => (
              <tr key={stock.id}>
                <td>
                  <input
                    className="field name"
                    value={stock.name}
                    aria-label="Stock name"
                    autoComplete="off"
                    onChange={(e) => patch(stock.id, { name: e.target.value })}
                  />
                </td>
                <td>
                  <NumField
                    value={stock.length}
                    onChange={(v) => patch(stock.id, { length: v ?? 0 })}
                    ariaLabel={`Length of ${stock.name || 'stock'} in millimetres`}
                  />
                </td>
                <td>
                  <NumField
                    value={stock.price}
                    onChange={(v) => patch(stock.id, { price: v ?? 0 })}
                    ariaLabel={`Price of ${stock.name || 'stock'} in Australian dollars`}
                  />
                </td>
                <td>
                  <NumField
                    value={stock.qty}
                    nullable
                    placeholder="∞"
                    onChange={(v) => patch(stock.id, { qty: v })}
                    ariaLabel={`Quantity of ${stock.name || 'stock'}, blank for unlimited`}
                    title="Blank = unlimited"
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={() => remove(stock.id)}
                    aria-label={`Remove ${stock.name || 'stock'}`}
                    title="Remove stock"
                  >
                    <TrashIcon />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* A new row starts blank. Copying the length above with no price would read as free,
          unlimited stock, which in a profile would reach every job that uses it. */}
      <button
        type="button"
        className="add-row"
        onClick={() => onChange([...rows, newStock()])}
      >
        <PlusIcon /> Add stock length
      </button>
    </div>
  )
}
