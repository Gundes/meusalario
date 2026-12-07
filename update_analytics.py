"""GA4 daily public aggregate statistics for Meu Salario Orion.

Authentication comes from Google Application Default Credentials provided by
GitHub Actions. Never commit or log service-account keys.
"""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import google.auth
from google.auth.transport.requests import AuthorizedSession

PROPERTY_ID = os.environ.get('GA4_PROPERTY_ID', '567619798')
OUTPUT = Path('analytics-stats.json')


def extract_metrics(report):
    """An empty GA4 report is a valid zero-traffic result, not an API failure."""
    rows = report.get('rows', [])
    if not rows:
        return 0, 0
    values = rows[0].get('metricValues', [])
    if len(values) != 2:
        raise RuntimeError('GA4 returned an incomplete metrics row; keeping prior published values')
    try:
        views = int(values[0]['value'])
        users = int(values[1]['value'])
    except (ValueError, TypeError, KeyError) as exc:
        raise RuntimeError('GA4 returned invalid metric values; keeping prior published values') from exc
    if views < 0 or users < 0:
        raise RuntimeError('GA4 returned negative metrics; keeping prior published values')
    return views, users


def main():
    credentials, _ = google.auth.default(
        scopes=['https://www.googleapis.com/auth/analytics.readonly']
    )
    session = AuthorizedSession(credentials)
    url = f'https://analyticsdata.googleapis.com/v1beta/properties/{PROPERTY_ID}:runReport'
    payload = {
        'dateRanges': [{'startDate': '2020-01-01', 'endDate': 'today'}],
        'metrics': [{'name': 'screenPageViews'}, {'name': 'totalUsers'}],
    }
    response = session.post(url, json=payload, timeout=45)
    if not response.ok:
        # Surface the actual API error reason without disclosing credentials.
        try:
            error = response.json().get('error', {})
            detail = error.get('message', 'No error detail')
            status = error.get('status', 'UNKNOWN')
        except (ValueError, AttributeError):
            detail, status = 'Non-JSON response', 'UNKNOWN'
        raise RuntimeError(f'GA4 request failed ({response.status_code}, {status}): {detail}')
    views, users = extract_metrics(response.json())
    OUTPUT.write_text(
        json.dumps({
            'pageViews': views,
            'totalUsers': users,
            'updatedAt': datetime.now(timezone.utc).isoformat(),
        }, indent=2, ensure_ascii=False) + '\n',
        encoding='utf-8',
    )
    print(f'Updated public aggregate statistics: {views} page views; {users} users.')


if __name__ == '__main__':
    main()
