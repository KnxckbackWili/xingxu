"""Adapt retained operational services to the compact immutable audit schema."""
from app.models import ChangeLog,User

def log_change(db, project_id, kind, row_id, action, user_id, label='', *, old_value=None,new_value=None,**_):
    user=db.get(User,user_id)
    row=ChangeLog(project_id=project_id,kind=kind,row_id=str(row_id),action=action,user_id=user_id,user_name=user.display_name if user else '',row_label=label,old_value=old_value,new_value=new_value)
    db.add(row)
    return row
