"""The five explicit missing-work rules shared by overview and snapshots."""

def calculate_gaps(snapshot):
    marks = {(mark['vehicle_id'], mark['step_id']) for mark in snapshot['marks']}
    details = {key: [] for key in ('vehicles', 'work', 'issues', 'documents', 'items')}
    for vehicle in snapshot['vehicles']:
        missing = [step['name'] for step in snapshot['steps'] if (vehicle['id'], step['id']) not in marks]
        if missing:
            details['vehicles'].append({'id': vehicle['id'], 'label': vehicle['vehicle_no'], 'missing': missing})
    for row in snapshot['work']:
        if not row['done']:
            details['work'].append({'id': row['id'], 'label': row['name'], 'stage': row['stage']})
    for row in snapshot['issues']:
        if not row['is_closed']:
            details['issues'].append({'id': row['id'], 'label': row['description']})
    submitted = {file['owner_id'] for file in snapshot['files'] if file['owner_kind'] == 'document'}
    for row in snapshot['documents']:
        if row.get('required', True) and row['id'] not in submitted:
            details['documents'].append({'id': row['id'], 'label': row['name']})
    for row in snapshot['items']:
        if not row['arrived']:
            details['items'].append({'id': row['id'], 'label': row['name']})
    return {'gaps': {key: len(rows) for key, rows in details.items()},
            'totals': {key: len(snapshot[key]) for key in details}, 'details': details}
