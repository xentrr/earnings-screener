import { useEffect, useState } from 'react';
import './App.css';

const BASE_URL = import.meta.env.BASE_URL;

function formatCurrency(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  if (Math.abs(num) >= 1e9) {
    return `$${(num / 1e9).toFixed(2)}B`;
  }
  if (Math.abs(num) >= 1e6) {
    return `$${(num / 1e6).toFixed(2)}M`;
  }
  return `$${num.toLocaleString()}`;
}

function formatNumber(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  return Number(value).toFixed(decimals);
}

export default function App() {
  const [watchlist, setWatchlist] = useState([]);
  const [lastUpdated, setLastUpdated] = useState('');
  const [selectedTicker, setSelectedTicker] = useState('');
  const [companyData, setCompanyData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let ignore = false;

    async function loadWatchlist() {
      try {
        const res = await fetch(`${BASE_URL}data/watchlist.json`);
        if (!res.ok) {
          throw new Error(`Failed to load watchlist (${res.status})`);
        }
        const json = await res.json();
        if (ignore) return;

        const companies = json.companies || [];
        setWatchlist(companies);
        setLastUpdated(json.updated_at || '');
        if (companies.length > 0) {
          setSelectedTicker(companies[0].ticker);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (!ignore) {
          setError(err.message);
          setLoading(false);
        }
      }
    }

    loadWatchlist();
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedTicker) return;
    let ignore = false;

    async function loadCompany() {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${BASE_URL}data/${selectedTicker}.json`);
        if (!res.ok) {
          throw new Error(`Failed to load ${selectedTicker}.json (${res.status})`);
        }
        const json = await res.json();
        if (!ignore) {
          setCompanyData(json);
        }
      } catch (err) {
        if (!ignore) {
          setError(err.message);
          setCompanyData(null);
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }

    loadCompany();
    return () => {
      ignore = true;
    };
  }, [selectedTicker]);

  const secFilings = companyData?.sec_recent_revenue || [];
  const marketData = companyData?.market_estimates_and_history || {};
  const earningsDates = marketData.earnings_dates || [];
  const earningsHistory = marketData.earnings_history || [];

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>Earnings & Consensus Tracker</h1>
          <p className="subtitle">
            SEC EDGAR filings + Wall Street consensus estimates
          </p>
        </div>
        {lastUpdated && (
          <span className="badge">
            Updated: {new Date(lastUpdated).toLocaleDateString()}
          </span>
        )}
      </header>

      <nav className="ticker-bar" aria-label="Watchlist tickers">
        {watchlist.map((item) => (
          <button
            key={item.ticker}
            type="button"
            className={`ticker-btn ${
              item.ticker === selectedTicker ? 'active' : ''
            }`}
            onClick={() => setSelectedTicker(item.ticker)}
          >
            <span className="ticker-symbol">{item.ticker}</span>
            <span className="ticker-rev">
              {formatCurrency(item.latest_sec_revenue_usd)}
            </span>
          </button>
        ))}
      </nav>

      {error && <div className="alert error">Error: {error}</div>}
      {loading && <div className="alert">Loading {selectedTicker} data...</div>}

      {!loading && companyData && (
        <main className="grid">
          <section className="card">
            <h2>
              {companyData.ticker} — Wall Street EPS Surprise History
            </h2>
            {earningsHistory.length === 0 ? (
              <p className="muted">No EPS history returned for this ticker.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Quarter</th>
                      <th>Consensus Est.</th>
                      <th>Actual EPS</th>
                      <th>Surprise %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {earningsHistory.map((row, idx) => {
                      const surprise = Number(row.surprisePercent ?? 0) * 100;
                      const isBeat = surprise >= 0;
                      return (
                        <tr key={`${row.quarter || idx}`}>
                          <td>{row.quarter || `Period ${idx + 1}`}</td>
                          <td>${formatNumber(row.epsEstimate)}</td>
                          <td>${formatNumber(row.epsActual)}</td>
                          <td className={isBeat ? 'pos' : 'neg'}>
                            {isBeat ? '+' : ''}
                            {formatNumber(surprise)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Upcoming & Recent Earnings Dates</h2>
            {earningsDates.length === 0 ? (
              <p className="muted">No scheduled earnings dates found.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>EPS Estimate</th>
                      <th>Reported EPS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {earningsDates.slice(0, 6).map((row) => (
                      <tr key={row.date}>
                        <td>{new Date(row.date).toLocaleDateString()}</td>
                        <td>
                          {row['EPS Estimate'] != null
                            ? `$${formatNumber(row['EPS Estimate'])}`
                            : '—'}
                        </td>
                        <td>
                          {row['Reported EPS'] != null
                            ? `$${formatNumber(row['Reported EPS'])}`
                            : 'Pending'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card full-width">
            <h2>
              Official SEC EDGAR Revenue Filings (CIK: {companyData.cik || 'N/A'})
            </h2>
            {secFilings.length === 0 ? (
              <p className="muted">No SEC XBRL revenue facts found.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Form</th>
                      <th>Fiscal Period</th>
                      <th>Period End</th>
                      <th>Filed Date</th>
                      <th>Reported Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {secFilings.map((filing) => (
                      <tr
                        key={`${filing.accession}-${filing.end}-${filing.form}`}
                      >
                        <td>
                          <span className="pill">{filing.form}</span>
                        </td>
                        <td>
                          {filing.fy} {filing.fp}
                        </td>
                        <td>{filing.end}</td>
                        <td>{filing.filed}</td>
                        <td className="mono">
                          {formatCurrency(filing.value_usd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </main>
      )}
    </div>
  );
}